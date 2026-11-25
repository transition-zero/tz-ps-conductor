from __future__ import annotations

import ast
import copy
import re
import tomllib
from pathlib import Path
from typing import Any

import pytest

_PYPROJECT = Path(__file__).parents[1] / "pyproject.toml"


def _import_linter_config() -> dict[str, Any]:
    with _PYPROJECT.open("rb") as file:
        config: dict[str, Any] = tomllib.load(file)["tool"]["importlinter"]
    return config


def _layered_packages(config: dict[str, Any]) -> set[str]:
    layered = next((c for c in config["contracts"] if c["type"] == "layers"), None)
    assert layered is not None, "no layers contract in pyproject.toml"
    return {package.strip() for layer in layered["layers"] for package in layer.split("|")}


def _list_packages_above(config: dict[str, Any], package: str) -> set[str]:
    layered = next(c for c in config["contracts"] if c["type"] == "layers")
    rows = [{name.strip() for name in row.split("|")} for row in layered["layers"]]
    position = next(index for index, row in enumerate(rows) if package in row)
    return set().union(*rows[:position])


def _list_unlisted_members(pyproject: dict[str, Any]) -> list[str]:
    """Each hand-kept list in pyproject.toml a new workspace member must join, against the
    members on disk. A package at or below the warehouse's or the object store's row is
    held by the layers contract, so the two adapter contracts list only those above it."""
    members = {path.parent.name for path in (_PYPROJECT.parent / "libs").glob("*/pyproject.toml")}
    packages = members | {"tz_ps_composer"}
    tool = pyproject["tool"]
    config = tool["importlinter"]
    contracts = {contract["name"]: contract for contract in config["contracts"]}
    expected = {
        "root_packages": (set(config["root_packages"]), packages),
        "mypy_path": (set(tool["mypy"]["mypy_path"]), {"src"} | {f"libs/{m}/src" for m in members}),
        # tz_ps_testing is the test fixtures themselves.
        "coverage source": (set(tool["coverage"]["run"]["source"]), packages - {"tz_ps_testing"}),
        # The fixtures may name a storage adapter.
        "only the warehouse library names a storage adapter": (
            set(contracts["only the warehouse library names a storage adapter"]["source_modules"]),
            _list_packages_above(config, "tz_ps_datawarehouse") - {"tz_ps_testing"},
        ),
        # The composition root is the one package that may name an object store adapter.
        "only the composition root names an object store adapter": (
            set(
                contracts["only the composition root names an object store adapter"][
                    "source_modules"
                ]
            ),
            _list_packages_above(config, "tz_ps_local_objectstore") - {"tz_ps_composer"},
        ),
    }
    return [
        f"{name} lacks {sorted(want - listed)} or holds {sorted(listed - want)}"
        for name, (listed, want) in expected.items()
        if listed != want
    ]


def test_every_workspace_member_is_in_each_hand_kept_list() -> None:
    with _PYPROJECT.open("rb") as file:
        pyproject = tomllib.load(file)
    layered = next(
        c for c in pyproject["tool"]["importlinter"]["contracts"] if c["type"] == "layers"
    )
    # A shipped module importing the fixtures would build a wheel that cannot be installed;
    # the top row is what forbids it.
    assert layered["layers"][0] == "tz_ps_testing"

    assert _list_unlisted_members(pyproject) == []


def test_a_member_missing_from_a_hand_kept_list_is_named() -> None:
    with _PYPROJECT.open("rb") as file:
        pyproject = tomllib.load(file)
    pyproject["tool"]["coverage"]["run"]["source"].remove("tz_ps_reader_support")

    assert _list_unlisted_members(pyproject) == [
        "coverage source lacks ['tz_ps_reader_support'] or holds []"
    ]


def test_every_root_package_has_a_layer() -> None:
    # import-linter does not flag a root package that no layer names: it is silently
    # unconstrained rather than a lint failure, so nothing but this test catches it.
    config = _import_linter_config()
    assert set(config["root_packages"]) == _layered_packages(config)


def _sync_invocations(text: str) -> list[str]:
    """The `uv sync` commands a deployment script actually runs.

    Comment lines are skipped: a commented-out `--extra` installs nothing, and
    counting it would let the guard pass on a deployment that ships without it.
    """
    joined = re.sub(r"\\\n\s*", " ", text)
    return [
        line
        for line in joined.splitlines()
        if "uv sync" in line and not line.lstrip().startswith("#")
    ]


def _extras_installed(root: Path, invocation: str) -> tuple[str, set[str]]:
    """The distributions an invocation installs, following `name[extra]` chains."""
    package = re.search(r"--package\s+([\w-]+)", invocation)
    extras = set(re.findall(r"--extra\s+([\w-]+)", invocation))
    assert package and extras, f"cannot read package/extras from: {invocation!r}"

    def optional(pyproject: Path) -> dict[str, list[str]]:
        with pyproject.open("rb") as handle:
            data = tomllib.load(handle)
        found: dict[str, list[str]] = data["project"].get("optional-dependencies", {})
        return found

    members = {
        _distribution(member / "pyproject.toml"): member / "pyproject.toml"
        for member in (root / "libs").iterdir()
        if (member / "pyproject.toml").is_file()
    }
    members[_distribution(root / "pyproject.toml")] = root / "pyproject.toml"

    installed: set[str] = set()
    pending = [(members[package.group(1)], extra) for extra in extras]
    while pending:
        pyproject, extra = pending.pop()
        for requirement in optional(pyproject).get(extra, []):
            name, _, rest = requirement.partition("[")
            installed.add(name.strip())
            if rest and name.strip() in members:
                pending.append((members[name.strip()], rest.rstrip("]").strip()))
    return package.group(1), installed


def _distribution(pyproject: Path) -> str:
    with pyproject.open("rb") as handle:
        return str(tomllib.load(handle)["project"]["name"])


def _framework_distributions(root: Path) -> list[str]:
    found = []
    for member in sorted((root / "libs").iterdir()):
        pyproject = member / "pyproject.toml"
        if not pyproject.is_file():
            continue
        with pyproject.open("rb") as handle:
            data = tomllib.load(handle)
        if "tz_ps_composer.frameworks" in data.get("project", {}).get("entry-points", {}):
            found.append(str(data["project"]["name"]))
    return found


@pytest.mark.parametrize("deployment", ["scripts/serve.sh"])
def test_every_framework_package_is_installed_by_the_deployment(deployment: str) -> None:
    """A framework installed but never discovered reads as having no component
    types at all. A stored network still loads, because the restore path trusts
    write-time validation, but every component degrades to a generic one and a
    later series write is refused without naming the framework as the cause.

    CI syncs every extra, so it cannot catch a framework a deployment does not
    install. This reads what the deployment actually runs. A script may keep a
    framework behind a switch such as `CALLIOPE=1`, so it has several `uv sync`
    lines: every framework must be installed by at least one of them.
    """
    root = Path(__file__).resolve().parents[1]
    invocations = _sync_invocations((root / deployment).read_text(encoding="utf-8"))
    assert invocations, f"no uv sync found in {deployment}; this test needs updating"

    installed: set[str] = set()
    for invocation in invocations:
        installed |= _extras_installed(root, invocation)[1]
    for distribution in _framework_distributions(root):
        assert distribution in installed, (
            f"{distribution} declares a framework entry point but {deployment} "
            f"does not install it on any path, so a deployed service would silently "
            f"have no such framework."
        )


_ENTRY_POINT_GROUPS = (
    "tz_ps_composer.frameworks",
    "tz_ps_composer.file_loaders",
    "tz_ps_runner.solvers",
)

# Each sits above the frameworks in the layers, so only a forbidden contract keeps a
# framework, file loader or solver package out of it.
_FRAMEWORK_BLIND_CONTRACTS = (
    "the composer does not know about frameworks",
    "the runner does not know about frameworks",
    "tz_ps_http must not import the framework or solver packages",
    "tz_ps_durable_runner may only depend on tz_ps_models, tz_ps_ports, and tz_ps_datawarehouse",
)


def _list_entry_point_packages(root: Path) -> list[str]:
    found: set[str] = set()
    for pyproject in sorted((root / "libs").glob("*/pyproject.toml")):
        with pyproject.open("rb") as handle:
            declared = tomllib.load(handle).get("project", {}).get("entry-points", {})
        for group in _ENTRY_POINT_GROUPS:
            for target in declared.get(group, {}).values():
                found.add(target.split(":")[0].split(".")[0])
    return sorted(found)


def _list_missing_bans(config: dict[str, Any], packages: list[str]) -> list[str]:
    contracts = {contract["name"]: contract for contract in config["contracts"]}
    missing = []
    for name in _FRAMEWORK_BLIND_CONTRACTS:
        forbidden = set(contracts[name]["forbidden_modules"]) if name in contracts else set()
        missing += [
            f"{package} is not forbidden in {name!r}"
            for package in packages
            if package not in forbidden
        ]
    return missing


def test_every_entry_point_package_is_in_each_framework_blind_contract() -> None:
    packages = _list_entry_point_packages(_PYPROJECT.parent)
    assert {"tz_ps_pypsa", "tz_ps_calliope", "tz_ps_solver_pypsa"} <= set(packages)

    assert _list_missing_bans(_import_linter_config(), packages) == []


def test_a_package_missing_from_one_contract_is_named_with_the_contract() -> None:
    config = copy.deepcopy(_import_linter_config())
    runner = next(c for c in config["contracts"] if c["name"] == _FRAMEWORK_BLIND_CONTRACTS[1])
    runner["forbidden_modules"].remove("tz_ps_calliope")

    assert _list_missing_bans(config, _list_entry_point_packages(_PYPROJECT.parent)) == [
        f"tz_ps_calliope is not forbidden in {_FRAMEWORK_BLIND_CONTRACTS[1]!r}"
    ]


def test_no_framework_blind_package_imports_a_sienna_package() -> None:
    config = _import_linter_config()
    contracts = {contract["name"]: contract for contract in config["contracts"]}
    sienna = sorted(path.name for path in (_PYPROJECT.parent / "libs").glob("tz_ps_*sienna*"))
    assert "tz_ps_sienna" in sienna
    blind = [*_FRAMEWORK_BLIND_CONTRACTS, "the support packages do not know about frameworks"]

    assert [
        f"{package} is not forbidden in {name!r}"
        for name in blind
        for package in sienna
        if package not in contracts[name]["forbidden_modules"]
    ] == []


def test_tz_ps_calliope_is_forbidden_calliope_and_xarray() -> None:
    config = _import_linter_config()

    assert config.get("include_external_packages") is True
    assert any(
        contract["type"] == "forbidden"
        and contract["source_modules"] == ["tz_ps_calliope"]
        and {"calliope", "xarray"} <= set(contract["forbidden_modules"])
        for contract in config["contracts"]
    )


# os itself stays importable, so an import contract cannot see these; the scan below does.
_OS_PROCESS_FUNCTIONS = re.compile(
    r"system|popen|fork|forkpty|startfile|posix_spawnp?|spawn[lv]p?e?|exec[lv]p?e?"
)


def _find_os_process_calls(root: Path) -> list[str]:
    found = []
    for path in sorted(root.rglob("*.py")):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if (
                isinstance(node, ast.Attribute)
                and isinstance(node.value, ast.Name)
                and node.value.id == "os"
            ):
                names = [node.attr]
            elif isinstance(node, ast.ImportFrom) and node.module == "os":
                names = [alias.name for alias in node.names]
            else:
                continue
            found += [
                f"{path}:{node.lineno}: os.{name}"
                for name in names
                if _OS_PROCESS_FUNCTIONS.fullmatch(name)
            ]
    return found


def test_tz_ps_sienna_imports_no_h5py_juliacall_or_process_launching_module() -> None:
    config = _import_linter_config()
    source = _PYPROJECT.parent / "libs" / "tz_ps_sienna" / "src" / "tz_ps_sienna"
    assert source.is_dir()

    assert any(
        contract["type"] == "forbidden"
        and contract["source_modules"] == ["tz_ps_sienna"]
        and {"h5py", "juliacall", "subprocess", "multiprocessing"}
        <= set(contract["forbidden_modules"])
        for contract in config["contracts"]
    )
    assert _find_os_process_calls(source) == []


def test_the_os_process_scan_finds_a_planted_call(tmp_path: Path) -> None:
    (tmp_path / "module.py").write_text(
        "import os\n"
        "from os import execvp, path\n"
        "os.system('julia')\n"
        "os.posix_spawn('julia', [], {})\n"
        "os.environ.get('HOME')\n"
        "os.path.join('a', 'b')\n",
        encoding="utf-8",
    )

    assert [hit.split(": ", 1)[1] for hit in _find_os_process_calls(tmp_path)] == [
        "os.execvp",
        "os.system",
        "os.posix_spawn",
    ]


def test_every_framework_package_is_forbidden_in_the_support_packages() -> None:
    # A support package is shared by every framework's reader or solver, so naming one
    # framework would make the others install it.
    libs = _PYPROJECT.parent / "libs"
    support = sorted(member.name for member in libs.glob("tz_ps_*_support") if member.is_dir())
    assert "tz_ps_reader_support" in support

    contract = next(
        (
            contract
            for contract in _import_linter_config()["contracts"]
            if contract["type"] == "forbidden" and set(contract["source_modules"]) <= set(support)
        ),
        None,
    )

    assert contract is not None, "no forbidden contract has a support package as its source"
    assert sorted(contract["source_modules"]) == support
    assert set(_list_entry_point_packages(_PYPROJECT.parent)) <= set(contract["forbidden_modules"])


def _imports_module(path: Path, module: str) -> bool:
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Import):
            names = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            names = [node.module]
        else:
            continue
        if any(name == module or name.startswith(f"{module}.") for name in names):
            return True
    return False


# PyPSA-only modules that need no pypsa import. _solve_log.py routes the pypsa and
# linopy loggers by name and reads the HiGHS log file linopy writes. _optimize_call.py
# builds the optimize arguments from tz_ps_pypsa.solve_options, which names the options
# without importing pypsa. solver.py is the entry point, which must load where pypsa is
# not installed; the solve that imports pypsa is in _solve.py. _limits_as_bounds.py reads
# PyPSA's row names off the linopy model it is given. errors.py holds the PyPSA solver's
# own errors, which name no pypsa type.
_PYPSA_ONLY_WITHOUT_THE_IMPORT = frozenset(
    {"_limits_as_bounds.py", "_solve_log.py", "_optimize_call.py", "errors.py", "solver.py"}
)


def test_every_pypsa_solver_module_imports_pypsa() -> None:
    # Code that never touches pypsa belongs in tz_ps_solver_support, where a second
    # framework's solver can reach it without installing pypsa.
    package = _PYPROJECT.parent / "libs" / "tz_ps_solver_pypsa" / "src" / "tz_ps_solver_pypsa"
    modules = {
        path.relative_to(package).as_posix(): path
        for path in sorted(package.rglob("*.py"))
        if path.name != "__init__.py"
    }
    assert modules, package

    assert [
        name
        for name, path in modules.items()
        if not _imports_module(path, "pypsa") and name not in _PYPSA_ONLY_WITHOUT_THE_IMPORT
    ] == []
    assert set(modules) >= _PYPSA_ONLY_WITHOUT_THE_IMPORT


def test_every_solver_package_is_in_the_warehouse_contract() -> None:
    libs = _PYPROJECT.parent / "libs"
    solvers = sorted(member.name for member in libs.glob("tz_ps_solver_*") if member.is_dir())
    assert "tz_ps_solver_pypsa" in solvers

    contract = next(
        (
            contract
            for contract in _import_linter_config()["contracts"]
            if contract["name"] == "a solver must not import the warehouse"
        ),
        None,
    )

    assert contract is not None
    assert sorted(contract["source_modules"]) == solvers
    assert contract["forbidden_modules"] == ["tz_ps_datawarehouse"]


def test_the_sienna_solver_does_not_import_the_warehouse() -> None:
    source = _PYPROJECT.parent / "libs" / "tz_ps_solver_sienna" / "src" / "tz_ps_solver_sienna"
    assert source.is_dir()

    assert any(
        contract["type"] == "forbidden"
        and "tz_ps_solver_sienna" in contract["source_modules"]
        and contract["forbidden_modules"] == ["tz_ps_datawarehouse"]
        for contract in _import_linter_config()["contracts"]
    )


# The composition root configures the OpenTelemetry SDK once; code below it records
# signals through opentelemetry-api alone. import-linter cannot forbid a subpackage of
# an external package, so this scan is what holds the rule.
_SDK_MODULES = ("opentelemetry.sdk", "opentelemetry.exporter")


def _list_packages_below_the_composer(config: dict[str, Any]) -> list[str]:
    layered = next(c for c in config["contracts"] if c["type"] == "layers")
    rows: list[str] = layered["layers"]
    below = rows[rows.index("tz_ps_composer") + 1 :]
    return [package.strip() for row in below for package in row.split("|")]


def _find_sdk_imports(root: Path) -> list[str]:
    found = []
    for path in sorted(root.rglob("*.py")):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Import):
                names = [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                names = [node.module]
            else:
                continue
            for name in names:
                if any(name == m or name.startswith(f"{m}.") for m in _SDK_MODULES):
                    found.append(f"{path}:{node.lineno}: {name}")
    return found


def test_no_package_below_the_composer_imports_the_opentelemetry_sdk() -> None:
    libs = _PYPROJECT.parent / "libs"
    sources = [
        libs / package / "src" / package
        for package in _list_packages_below_the_composer(_import_linter_config())
    ]
    assert all(source.is_dir() for source in sources), sources

    assert [hit for source in sources for hit in _find_sdk_imports(source)] == []


def test_the_sdk_import_scan_finds_an_sdk_import(tmp_path: Path) -> None:
    (tmp_path / "module.py").write_text(
        "from opentelemetry.sdk.trace import TracerProvider\n"
        "import opentelemetry.exporter.otlp\n"
        "from opentelemetry import trace\n",
        encoding="utf-8",
    )

    assert [hit.split(": ", 1)[1] for hit in _find_sdk_imports(tmp_path)] == [
        "opentelemetry.sdk.trace",
        "opentelemetry.exporter.otlp",
    ]


def _find_private_imports(source: Path) -> list[str]:
    found: list[str] = []
    for path in sorted(source.rglob("*.py")):
        owner = path.relative_to(source).parts[0]
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if not (isinstance(node, ast.ImportFrom) and node.level == 0 and node.module):
                continue
            package = node.module.split(".")[0]
            if not package.startswith("tz_ps_") or package == owner:
                continue
            found.extend(
                f"{path}:{node.lineno}: {alias.name} from {node.module}"
                for alias in node.names
                if alias.name.startswith("_") and not alias.name.startswith("__")
            )
    return found


def test_no_package_imports_another_packages_private_name() -> None:
    sources = [_PYPROJECT.parent / "src", *sorted((_PYPROJECT.parent / "libs").glob("*/src"))]

    assert [hit for source in sources for hit in _find_private_imports(source)] == []


def test_the_private_import_scan_finds_a_private_import(tmp_path: Path) -> None:
    package = tmp_path / "tz_ps_one"
    package.mkdir()
    (package / "module.py").write_text(
        "from tz_ps_two.thing import _hidden, shown, __version__\n"
        "from tz_ps_one.other import _own\n"
        "from tz_ps_two import _also_hidden as renamed\n",
        encoding="utf-8",
    )

    assert [hit.split(": ", 1)[1] for hit in _find_private_imports(tmp_path)] == [
        "_hidden from tz_ps_two.thing",
        "_also_hidden from tz_ps_two",
    ]


def test_the_models_package_does_not_depend_on_pandas() -> None:
    models = Path(__file__).parents[1] / "libs" / "tz_ps_models"
    with (models / "pyproject.toml").open("rb") as handle:
        dependencies = tomllib.load(handle)["project"]["dependencies"]
    assert [re.split(r"[<>=!~\[ ]", dependency)[0] for dependency in dependencies] == [
        "numpy",
        "pydantic",
        "tz-ps-expressions",
    ]
    for module in (models / "src").rglob("*.py"):
        for node in ast.walk(ast.parse(module.read_text())):
            if isinstance(node, ast.Import):
                imported = [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom):
                imported = [node.module or ""]
            else:
                continue
            assert not any(name.split(".")[0] == "pandas" for name in imported), module


def test_only_the_model_yaml_module_of_the_calliope_reader_may_import_calliope() -> None:
    # A NetCDF file needs no Calliope, so a host that imports only .nc files must not
    # have to install it. Calliope resolves a model.yaml's templates and imports, so that
    # one module may.
    package = _PYPROJECT.parent / "libs" / "tz_ps_reader_calliope" / "src"
    modules = sorted(
        ".".join(path.relative_to(package).with_suffix("").parts)
        for path in package.rglob("*.py")
        if path.stem not in ("__init__", "_model_yaml")
    )
    assert "tz_ps_reader_calliope._netcdf" in modules

    sources = [
        contract["source_modules"]
        for contract in _import_linter_config()["contracts"]
        if contract["type"] == "forbidden" and "calliope" in contract["forbidden_modules"]
    ]

    def is_covered(module: str) -> bool:
        return any(
            module == source or module.startswith(f"{source}.")
            for listed in sources
            for source in listed
        )

    assert [module for module in modules if not is_covered(module)] == []
    if (package / "tz_ps_reader_calliope" / "_model_yaml.py").is_file():
        assert not is_covered("tz_ps_reader_calliope._model_yaml")
