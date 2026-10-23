from __future__ import annotations

import ast
import importlib
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Final

from tz_ps_models import NetworkRef

from tz_ps_workflow._registry import (
    STEP_ENTRY_POINT_GROUP,
    StepRegistry,
    discover_step_modules,
    discover_steps,
)
from tz_ps_workflow._source import Source


@dataclass(frozen=True)
class ImportedName:
    module: str
    name: str
    value: object


# Each name that the generator imports from a package of the workflow itself.
_WORKFLOW_NAMES: Final[Mapping[str, Mapping[str, ImportedName]]] = {
    "tz_ps_models": {"NetworkRef": ImportedName("tz_ps_models", "NetworkRef", NetworkRef)},
}


@dataclass(frozen=True)
class _Alias:
    module: str
    node: ast.alias


def parse_imports(
    source: Source, statements: Sequence[ast.ImportFrom]
) -> Mapping[str, ImportedName]:
    """Checks every line against the modules that the entry points announce before it imports
    any module, and then imports those modules alone."""
    announced = discover_step_modules()
    aliases = [
        alias
        for statement in statements
        for alias in _validate_import(source, statement, announced)
    ]
    _validate_distinct_names(source, aliases)
    registry = discover_steps()
    return {alias.node.name: _parse_name(source, registry, alias) for alias in aliases}


def _validate_import(
    source: Source, statement: ast.ImportFrom, announced: frozenset[str]
) -> list[_Alias]:
    module = _validate_module(source, statement, announced)
    aliases = [_Alias(module, node) for node in statement.names]
    for alias in aliases:
        _validate_own_name(source, alias)
        if module not in announced:
            _validate_workflow_name(source, alias)
    return aliases


def _validate_module(source: Source, statement: ast.ImportFrom, announced: frozenset[str]) -> str:
    module = statement.module
    if statement.level or module is None:
        raise source.build_refusal(statement, "a generated module names each module in full")
    if module not in announced and module not in _WORKFLOW_NAMES:
        raise source.build_refusal(
            statement,
            f"no {STEP_ENTRY_POINT_GROUP} entry point announces the module {module!r}, and a "
            "generated module imports steps from an announced module alone",
        )
    return module


def _validate_own_name(source: Source, alias: _Alias) -> None:
    if alias.node.asname is not None or alias.node.name == "*":
        raise source.build_refusal(alias.node, "a generated module imports each name as itself")


def _validate_workflow_name(source: Source, alias: _Alias) -> None:
    given = _WORKFLOW_NAMES[alias.module]
    if alias.node.name not in given:
        raise source.build_refusal(
            alias.node,
            f"a generated module imports only {', '.join(sorted(given))} from {alias.module}",
        )


def _validate_distinct_names(source: Source, aliases: Sequence[_Alias]) -> None:
    imported: set[str] = set()
    for alias in aliases:
        if alias.node.name in imported:
            raise source.build_refusal(alias.node, f"the module imports {alias.node.name} twice")
        imported.add(alias.node.name)


def _parse_name(source: Source, registry: StepRegistry, alias: _Alias) -> ImportedName:
    """A step that the module defines, or a class that it holds, such as an Enum."""
    workflow_name = _WORKFLOW_NAMES.get(alias.module, {}).get(alias.node.name)
    if workflow_name is not None:
        return workflow_name
    registry.validate_imported_module(alias.module)
    value = getattr(importlib.import_module(alias.module), alias.node.name, None)
    if registry.has_step(alias.module, alias.node.name) or isinstance(value, type):
        return ImportedName(alias.module, alias.node.name, value)
    raise source.build_refusal(
        alias.node,
        f"the step module {alias.module} defines no step and holds no class {alias.node.name}",
    )
