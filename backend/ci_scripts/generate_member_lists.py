"""Write the lists in ``pyproject.toml`` and ``mutation.toml`` that name the workspace members.

A framework is ``tz_ps_<slug>``, ``tz_ps_files_<slug>`` and ``tz_ps_solver_<slug>``, each found
by the entry point it declares. Add them under ``libs/``, run this, then ``uv lock`` and
``make release-manifest``. The slug is no word that shared code uses, because
``tests/test_framework_leaks.py`` bans it there. The import contracts ban each library whose
logger a framework names under ``tz_ps_conductor.library_loggers``, unless a shared package
depends on it.

What stays by hand: the layer of any other member, a framework's helper package in
``_NOT_SHARED``, and for a framework, its extra in
``tz_ps_http``, how ``scripts/serve.sh`` installs it, its version pins and their Dependabot
rules, a CI shard if its runtime is too heavy for the others, and what
``tests/test_release_manifest.py`` pins: its entry points, or its packages in ``_NOT_RELEASED``.

After a package is deleted, this names what else in the two files still holds its name, and
``uv lock`` the members that do.

Usage, without the project, which uv cannot load while a list names a deleted package:
    uv run --no-project python ci_scripts/generate_member_lists.py
    uv run --no-project python ci_scripts/generate_member_lists.py --check
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import tomllib
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

BACKEND_DIR = Path(__file__).resolve().parent.parent

_ROOT = "tz_ps_conductor"
_FIXTURES = "tz_ps_testing"
_LAYERS = "packages are layered"
# A package that declares more than one takes the first, the highest layer.
_PREFIXES = {
    "tz_ps_runner.solvers": "tz_ps_solver_",
    "tz_ps_conductor.network_file_formats": "tz_ps_files_",
    "tz_ps_conductor.frameworks": "tz_ps_",
}
_SOLVERS, _FILES, _FRAMEWORKS = _PREFIXES
# The app has a contract of its own. The demo networks and the fixtures are a framework's.
_NOT_SHARED = {"tz_ps_app", "tz_ps_demo_data", _FIXTURES}


@dataclass(frozen=True)
class Workspace:
    members: set[str]
    plugins: dict[str, set[str]]
    """The packages of each entry point group."""
    runtimes: set[str]
    """The third-party packages the frameworks run on, by the loggers they declare."""

    @property
    def plugin_packages(self) -> set[str]:
        return set().union(*self.plugins.values())

    def replace_plugins(self, listed: Iterable[str], plugins: set[str]) -> set[str]:
        """Keeps what is listed by hand, but for a ``tz_ps_`` package that is no longer a member."""
        kept = (self.members | {_ROOT}) - self.plugin_packages
        return {
            name for name in listed if name.split(".")[0] in kept or not name.startswith("tz_ps_")
        } | plugins


def read_workspace(backend: Path) -> Workspace:
    members: set[str] = set()
    plugins: dict[str, set[str]] = {group: set() for group in _PREFIXES}
    runtimes: set[str] = set()
    root = tomllib.loads((backend / "pyproject.toml").read_text("utf-8"))["project"]
    shared_requirements = list(root["dependencies"])
    for path in sorted(backend.glob("libs/*/pyproject.toml")):
        package = path.parent.name
        members.add(package)
        project = tomllib.loads(path.read_text("utf-8"))["project"]
        declared = project.get("entry-points", {})
        group = next((group for group in _PREFIXES if declared.get(group)), None)
        if group is None:
            if package not in _NOT_SHARED:
                shared_requirements += project.get("dependencies", [])
                for extra in project.get("optional-dependencies", {}).values():
                    shared_requirements += extra
            continue
        if not package.startswith(_PREFIXES[group]):
            raise ValueError(f"{path}: declares {group}, so name it {_PREFIXES[group]}<framework>")
        if project["name"] != package.replace("_", "-"):
            raise ValueError(f"{path}: name the project {package.replace('_', '-')}")
        plugins[group].add(package)
        loggers = declared.get("tz_ps_conductor.library_loggers", {}).values()
        runtimes |= {logger.split(".")[0] for logger in loggers}
    for group, packages in plugins.items():
        for package in packages:
            framework = f"tz_ps_{package.removeprefix(_PREFIXES[group])}"
            if framework not in plugins[_FRAMEWORKS]:
                raise ValueError(f"{package} needs a framework package named {framework}")
    for framework in plugins[_FRAMEWORKS]:
        for group in (_SOLVERS, _FILES):
            package = _PREFIXES[group] + framework.removeprefix("tz_ps_")
            if package in members - plugins[group]:
                raise ValueError(f"{package} declares no {group} entry point")
    shared = {
        re.split(r"[^A-Za-z0-9._-]", requirement, maxsplit=1)[0].replace("-", "_").lower()
        for requirement in shared_requirements
    }
    return Workspace(members, plugins, runtimes - shared)


def _build_layers(workspace: Workspace, layers: list[str]) -> list[str]:
    rows = [[name.strip() for name in row.split("|")] for row in layers]
    added: dict[int, set[str]] = {}
    for group, packages in workspace.plugins.items():
        if not packages:
            continue
        at = next((at for at, row in enumerate(rows) if packages & set(row)), None)
        if at is None:
            raise ValueError(f"no layer holds a package that declares {group}")
        added.setdefault(at, set()).update(packages)
    built = []
    for at, row in enumerate(rows):
        kept = workspace.replace_plugins(row, added.get(at, set()))
        built.append(" | ".join(sorted(kept)))
    return [row for row in built if row]


def _list_above(layers: list[str], package: str) -> set[str]:
    rows = [set(row.split(" | ")) for row in layers]
    position = next(at for at, row in enumerate(rows) if package in row)
    return set().union(*rows[:position])


def _build_extras(workspace: Workspace) -> dict[str, list[str]]:
    extras = {}
    for framework in sorted(workspace.plugins[_FRAMEWORKS]):
        slug = framework.removeprefix("tz_ps_")
        files = {f"tz_ps_files_{slug}"} & workspace.plugins[_FILES]
        solver = {f"tz_ps_solver_{slug}"} & workspace.plugins[_SOLVERS]
        name = slug.replace("_", "-")
        if name in extras or f"{name}-import" in extras:
            raise ValueError(f"{framework} needs an extra that another framework has")
        extras[name] = _name_distributions([framework, *files, *solver])
        extras[f"{name}-import"] = _name_distributions([framework, *files])
    return extras


def _name_distributions(packages: Iterable[str]) -> list[str]:
    return [package.replace("_", "-") for package in packages]


def _split_table(text: str, start: str) -> tuple[str, str, str]:
    """The text up to the line ``start``, the rest of its table, and the text after that."""
    lines = list(re.finditer(rf"^{re.escape(start)}\n", text, re.MULTILINE))
    if len(lines) != 1:
        raise ValueError(f"cannot edit a list: {len(lines)} lines are {start!r}, not one")
    line = lines[0]
    following = re.compile(r"^\[", re.MULTILINE).search(text, line.end())
    end = following.start() if following else len(text)
    return text[: line.end()], text[line.end() : end], text[end:]


def _write_list(text: str, start: str, key: str, values: list[str]) -> str:
    """Replaces one list in the table that holds the line ``start``, or adds it there."""
    before, table, after = _split_table(text, start)
    items = [json.dumps(value) for value in values]
    written = f"{key} = [{', '.join(items)}]\n"
    if len(written) > 101:
        written = f"{key} = [\n" + "".join(f"    {item},\n" for item in items) + "]\n"
    pattern = re.compile(rf"^{re.escape(key)} = \[[^\]]*\]\n", re.MULTILINE)
    found = pattern.search(table)
    if found and "#" in found[0]:
        raise ValueError(f"cannot edit a list that holds a comment: {key}")
    table = table.replace(found[0], written, 1) if found else written + table
    return before + table + after


def _write_extras(workspace: Workspace, text: str, current: dict[str, list[str]]) -> str:
    for extra, distributions in reversed(_build_extras(workspace).items()):
        framework = distributions[0].removeprefix("tz-ps-")
        own = {f"tz-ps-{framework}", f"tz-ps-files-{framework}", f"tz-ps-solver-{framework}"}
        if not own.issuperset(current.get(extra, [])):
            raise ValueError(
                f"the extra {extra!r} of tz-ps-{framework} may hold only its own packages"
            )
        text = _write_list(text, "[project.optional-dependencies]", extra, distributions)
    return text


def _write_sources(workspace: Workspace, text: str, listed: Iterable[str]) -> str:
    before, table, after = _split_table(text, "[tool.uv.sources]")
    missing = set(_name_distributions(workspace.plugin_packages)) - set(listed)
    added = "".join(f"{name} = {{ workspace = true }}\n" for name in sorted(missing))
    return before + added + table + after


def build_pyproject(workspace: Workspace, text: str) -> str:
    document = tomllib.loads(text)
    contracts: dict[str, dict[str, Any]] = {
        contract["name"]: contract for contract in document["tool"]["importlinter"]["contracts"]
    }
    packages = workspace.members | {_ROOT}
    plugins = workspace.plugin_packages
    layers = _build_layers(workspace, contracts[_LAYERS]["layers"])
    durable = (
        "tz_ps_durable_runner may only depend on tz_ps_models, tz_ps_ports, and tz_ps_datawarehouse"
    )
    solver = "a solver must not import the warehouse"
    shared = "a shared package does not know about frameworks"
    app = "the app imports no framework itself"
    in_contracts: list[tuple[str, str, set[str]]] = [
        (
            "only the warehouse library names a storage adapter",
            "source_modules",
            _list_above(layers, "tz_ps_datawarehouse") - {_FIXTURES},
        ),
        (
            "only the composition root names an object store adapter",
            "source_modules",
            _list_above(layers, "tz_ps_local_objectstore") - {_ROOT},
        ),
        (
            "a framework package does not know the expression grammar",
            "source_modules",
            workspace.plugins[_FRAMEWORKS],
        ),
        (
            solver,
            "source_modules",
            workspace.replace_plugins(
                contracts[solver]["source_modules"], workspace.plugins[_SOLVERS]
            ),
        ),
        (shared, "source_modules", packages - plugins - _NOT_SHARED),
        (
            shared,
            "forbidden_modules",
            workspace.replace_plugins(
                contracts[shared]["forbidden_modules"], plugins | workspace.runtimes
            ),
        ),
        (
            app,
            "forbidden_modules",
            workspace.replace_plugins(
                contracts[app]["forbidden_modules"], plugins | workspace.runtimes
            ),
        ),
        (
            durable,
            "forbidden_modules",
            workspace.replace_plugins(contracts[durable]["forbidden_modules"], plugins),
        ),
    ]
    sources = ["src", *(f"libs/{member}/src" for member in sorted(workspace.members))]
    text = _write_extras(workspace, text, document["project"]["optional-dependencies"])
    text = _write_list(text, "[tool.mypy]", "mypy_path", sources)
    text = _write_list(text, "[tool.importlinter]", "root_packages", sorted(packages))
    text = _write_list(text, "[tool.coverage.run]", "source", sorted(packages - {_FIXTURES}))
    text = _write_list(text, f'name = "{_LAYERS}"', "layers", layers)
    for name, key, modules in in_contracts:
        text = _write_list(text, f'name = "{name}"', key, sorted(modules))
    return _write_sources(workspace, text, document["tool"]["uv"]["sources"])


def build_mutation(workspace: Workspace, text: str) -> str:
    listed = {package["name"] for package in tomllib.loads(text)["packages"]}
    missing = sorted(workspace.members - listed - {_FIXTURES})
    return text + "".join(
        f'\n[[packages]]\nname = "{name}"\npath = "libs/{name}"\n' for name in missing
    )


def _list_deleted(workspace: Workspace, held: object, at: str = "") -> list[str]:
    """Where a parsed file still names a package that is not under ``libs/``."""
    match held:
        case dict():
            return [
                found
                for key, value in held.items()
                for found in [
                    *_list_deleted(workspace, key, at),
                    *_list_deleted(workspace, value, f"{at}.{key}".lstrip(".")),
                ]
            ]
        case list():
            return [found for value in held for found in _list_deleted(workspace, value, at)]
        case str():
            known = workspace.members | {_ROOT, "tz_ps_conductor_backend"}
            names = re.findall(r"\btz[-_]ps[-_][a-z0-9_-]*[a-z0-9](?![a-z0-9_*?-])", held)
            return [f"{at}: {name}" for name in names if name.replace("-", "_") not in known]
    return []


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="fail when a list is out of date")
    is_check = parser.parse_args(argv).check
    workspace = read_workspace(BACKEND_DIR)
    stale = {}
    deleted: list[str] = []
    for name, build in (("pyproject.toml", build_pyproject), ("mutation.toml", build_mutation)):
        path = BACKEND_DIR / name
        current = path.read_text(encoding="utf-8")
        generated = build(workspace, current)
        # uv cannot start on a file that does not parse, so nothing is written until both do.
        try:
            parsed = tomllib.loads(generated)
        except tomllib.TOMLDecodeError as error:
            raise ValueError(f"cannot edit a list in {path}: {error}") from error
        deleted += [f"{name}: {found}" for found in _list_deleted(workspace, parsed)]
        if generated != current:
            stale[path] = generated
    if is_check and stale:
        names = " and ".join(path.name for path in stale)
        print(f"{names} out of date with libs/; run `make member-lists`.")
        return 1
    for path, generated in stale.items():
        path.write_text(generated, encoding="utf-8", newline="\n")
    if deleted:
        print("Not under libs/; remove by hand:", *deleted, sep="\n  ")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
