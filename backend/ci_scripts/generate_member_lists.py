"""Write the lists in ``pyproject.toml`` and ``mutation.toml`` that name the workspace members.

A framework is ``tz_ps_<slug>``, ``tz_ps_files_<slug>`` and ``tz_ps_solver_<slug>``, each found
by the entry point it declares. Add them under ``libs/`` and run this. What stays a choice: the
layer of any other member, and for a framework, its extra in ``tz_ps_http``, how
``scripts/serve.sh`` installs it, and a CI shard if its runtime is too heavy for the others.

Usage:
    uv run python ci_scripts/generate_member_lists.py
    uv run python ci_scripts/generate_member_lists.py --check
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
        """Keeps what is listed by hand, without a member that is gone."""
        known = self.members | {_ROOT}
        return {name for name in listed if name in known - self.plugin_packages} | plugins


def read_workspace(backend: Path) -> Workspace:
    members: set[str] = set()
    plugins: dict[str, set[str]] = {group: set() for group in _PREFIXES}
    runtimes: set[str] = set()
    for path in sorted(backend.glob("libs/*/pyproject.toml")):
        package = path.parent.name
        members.add(package)
        declared = tomllib.loads(path.read_text("utf-8"))["project"].get("entry-points", {})
        group = next((group for group in _PREFIXES if group in declared), None)
        if group is None:
            continue
        plugins[group].add(package)
        loggers = declared.get("tz_ps_conductor.library_loggers", {}).values()
        runtimes |= {logger.split(".")[0] for logger in loggers}
    for group, packages in plugins.items():
        for package in packages:
            framework = f"tz_ps_{package.removeprefix(_PREFIXES[group])}"
            if framework not in plugins[_FRAMEWORKS]:
                raise ValueError(f"{package} needs a framework package named {framework}")
    return Workspace(members, plugins, runtimes)


def _build_layers(workspace: Workspace, layers: list[str]) -> list[str]:
    rows = [[name.strip() for name in row.split("|")] for row in layers]
    added: dict[int, set[str]] = {}
    for group, packages in workspace.plugins.items():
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
        extras[name] = _name_distributions([framework, *files, *solver])
        extras[f"{name}-import"] = _name_distributions([framework, *files])
    return extras


def _name_distributions(packages: Iterable[str]) -> list[str]:
    return [package.replace("_", "-") for package in packages]


def _write_list(text: str, start: str, key: str, values: list[str]) -> str:
    """Replaces one list in the table that holds the line ``start``, or adds it there."""
    line = re.search(rf"^{re.escape(start)}\n", text, re.MULTILINE)
    if line is None:
        raise ValueError(f"no line {start!r}")
    following = re.compile(r"^\[", re.MULTILINE).search(text, line.end())
    end = following.start() if following else len(text)
    table = text[line.end() : end]
    items = [json.dumps(value) for value in values]
    written = f"{key} = [{', '.join(items)}]\n"
    if len(written) > 101:
        written = f"{key} = [\n" + "".join(f"    {item},\n" for item in items) + "]\n"
    pattern = re.compile(rf"^{re.escape(key)} = \[[^\]]*\]\n", re.MULTILINE)
    if pattern.search(table):
        table = pattern.sub(lambda _: written, table, count=1)
    else:
        table = written + table
    return text[: line.end()] + table + text[end:]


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
        (shared, "forbidden_modules", plugins | workspace.runtimes),
        ("the app imports no framework itself", "forbidden_modules", plugins | workspace.runtimes),
        (
            durable,
            "forbidden_modules",
            workspace.replace_plugins(contracts[durable]["forbidden_modules"], plugins),
        ),
    ]
    sources = ["src", *(f"libs/{member}/src" for member in sorted(workspace.members))]
    for extra, distributions in _build_extras(workspace).items():
        text = _write_list(text, "[project.optional-dependencies]", extra, distributions)
    text = _write_list(text, "[tool.mypy]", "mypy_path", sources)
    text = _write_list(text, "[tool.importlinter]", "root_packages", sorted(packages))
    text = _write_list(text, "[tool.coverage.run]", "source", sorted(packages - {_FIXTURES}))
    text = _write_list(text, f'name = "{_LAYERS}"', "layers", layers)
    for name, key, modules in in_contracts:
        text = _write_list(text, f'name = "{name}"', key, sorted(modules))
    known = document["tool"]["uv"]["sources"]
    missing = [name for name in _name_distributions(sorted(plugins)) if name not in known]
    header = "[tool.uv.sources]\n"
    added = "".join(f"{name} = {{ workspace = true }}\n" for name in missing)
    return text.replace(header, header + added, 1)


def build_mutation(workspace: Workspace, text: str) -> str:
    listed = {package["name"] for package in tomllib.loads(text)["packages"]}
    missing = sorted(workspace.members - listed - {_FIXTURES})
    return text + "".join(
        f'\n[[packages]]\nname = "{name}"\npath = "libs/{name}"\n' for name in missing
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="fail when a list is out of date")
    is_check = parser.parse_args(argv).check
    workspace = read_workspace(BACKEND_DIR)
    stale = []
    for name, build in (("pyproject.toml", build_pyproject), ("mutation.toml", build_mutation)):
        path = BACKEND_DIR / name
        current = path.read_text(encoding="utf-8")
        generated = build(workspace, current)
        if generated == current:
            continue
        stale.append(name)
        if not is_check:
            path.write_text(generated, encoding="utf-8", newline="\n")
    if is_check and stale:
        print(f"{' and '.join(stale)} out of date with libs/; run `make member-lists`.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
