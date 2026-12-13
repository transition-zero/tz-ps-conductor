from __future__ import annotations

import ast
import importlib
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Annotated, Final

from tz_ps_models import NetworkRef, VersionId

from tz_ps_conductor import Network
from tz_ps_workflow import three_valued
from tz_ps_workflow._conditions import THREE_VALUED_FUNCTIONS
from tz_ps_workflow._frameworks import OfFramework
from tz_ps_workflow._loop_pass import LoopPass
from tz_ps_workflow._loops import Finished, LoopResult, NextPass, OnLimit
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


FINISHED: Final = ImportedName("tz_ps_workflow", "Finished", Finished)
NEXT_PASS: Final = ImportedName("tz_ps_workflow", "NextPass", NextPass)
LOOP_PASS: Final = ImportedName("tz_ps_workflow", "LoopPass", LoopPass)
# The parser reads a loop call by its name alone, so it needs no object.
LOOP_UNTIL: Final = ImportedName("tz_ps_workflow", "loop_until", None)
FOR_EACH: Final = ImportedName("tz_ps_workflow", "for_each", None)
RUN_FUNCTION: Final = ImportedName("tz_ps_workflow", "run_function", None)

# Each name that the generator imports from a module that is not a step module.
_WORKFLOW_NAMES: Final[Mapping[str, Mapping[str, ImportedName]]] = {
    "typing": {"Annotated": ImportedName("typing", "Annotated", Annotated)},
    "tz_ps_conductor": {"Network": ImportedName("tz_ps_conductor", "Network", Network)},
    "tz_ps_models": {
        "NetworkRef": ImportedName("tz_ps_models", "NetworkRef", NetworkRef),
        "VersionId": ImportedName("tz_ps_models", "VersionId", VersionId),
    },
    "tz_ps_workflow": {
        "Finished": FINISHED,
        "LoopPass": LOOP_PASS,
        "LoopResult": ImportedName("tz_ps_workflow", "LoopResult", LoopResult),
        "NextPass": NEXT_PASS,
        "OfFramework": ImportedName("tz_ps_workflow", "OfFramework", OfFramework),
        "OnLimit": ImportedName("tz_ps_workflow", "OnLimit", OnLimit),
        "for_each": FOR_EACH,
        "loop_until": LOOP_UNTIL,
        "run_function": RUN_FUNCTION,
    },
    three_valued.__name__: {
        function.__name__: ImportedName(three_valued.__name__, function.__name__, function)
        for function in THREE_VALUED_FUNCTIONS.values()
    },
}


def is_parsable_module(module: str, announced: frozenset[str]) -> bool:
    return module in announced or module in _WORKFLOW_NAMES


def is_workflow_class(value: type) -> bool:
    return any(
        imported.value is value for names in _WORKFLOW_NAMES.values() for imported in names.values()
    )


@dataclass(frozen=True)
class _Alias:
    module: str
    node: ast.alias


def parse_imports(
    source: Source, statements: Sequence[ast.ImportFrom], read_names: frozenset[str]
) -> Mapping[str, ImportedName]:
    """Checks every line against the modules that the entry points announce before it imports
    any module, and then imports those modules alone."""
    check = _ImportCheck(source, discover_step_modules(), read_names)
    aliases = [alias for statement in statements for alias in check.validate_import(statement)]
    registry = discover_steps()
    return {alias.node.name: _parse_name(source, registry, alias) for alias in aliases}


@dataclass
class _ImportCheck:
    """``imported`` holds each name of the lines checked so far."""

    source: Source
    announced: frozenset[str]
    read_names: frozenset[str]
    imported: set[str] = field(default_factory=set)

    def validate_import(self, statement: ast.ImportFrom) -> list[_Alias]:
        module = self._validate_module(statement)
        aliases = [_Alias(module, node) for node in statement.names]
        for alias in aliases:
            self._validate_alias(alias)
        return aliases

    def _validate_module(self, statement: ast.ImportFrom) -> str:
        module = statement.module
        if statement.level or module is None:
            raise self.source.build_refusal(
                statement, "a generated module names each module in full"
            )
        if not is_parsable_module(module, self.announced):
            raise self.source.build_unannounced_module_refusal(
                statement,
                f"no {STEP_ENTRY_POINT_GROUP} entry point announces the module {module!r}, and a "
                "generated module imports steps from an announced module alone",
                module,
            )
        return module

    def _validate_alias(self, alias: _Alias) -> None:
        name = alias.node.name
        if alias.node.asname is not None or name == "*":
            raise self.source.build_refusal(
                alias.node, "a generated module imports each name as itself"
            )
        if alias.module not in self.announced:
            _validate_workflow_name(self.source, alias)
        if name in self.imported:
            raise self.source.build_refusal(alias.node, f"the module imports {name} twice")
        if name not in self.read_names:
            raise self.source.build_refusal(
                alias.node, f"the module imports {name} and never names it"
            )
        self.imported.add(name)


def _validate_workflow_name(source: Source, alias: _Alias) -> None:
    given = _WORKFLOW_NAMES[alias.module]
    if alias.node.name not in given:
        raise source.build_refusal(
            alias.node,
            f"a generated module imports only {', '.join(sorted(given))} from {alias.module}",
        )


def _parse_name(source: Source, registry: StepRegistry, alias: _Alias) -> ImportedName:
    """A step that the module defines, or a class that it holds, such as an Enum."""
    workflow_name = _WORKFLOW_NAMES.get(alias.module, {}).get(alias.node.name)
    if workflow_name is not None:
        return workflow_name
    registry.validate_imported_module(alias.module)
    try:
        value = getattr(importlib.import_module(alias.module), alias.node.name, None)
        is_class = isinstance(value, type)
    except Exception as error:
        raise source.build_refusal(
            alias.node, f"the step module {alias.module} cannot give {alias.node.name}"
        ) from error
    if registry.has_step(alias.module, alias.node.name) or is_class:
        return ImportedName(alias.module, alias.node.name, value)
    raise source.build_refusal(
        alias.node,
        f"the step module {alias.module} defines no step and holds no class {alias.node.name}",
    )
