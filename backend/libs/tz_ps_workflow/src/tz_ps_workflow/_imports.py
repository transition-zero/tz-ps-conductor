from __future__ import annotations

import re
import sys
from collections.abc import Iterator
from enum import Enum
from typing import Final, TypeAlias

from pydantic import BaseModel

from tz_ps_workflow._changes import AttributeChange
from tz_ps_workflow._comparisons import Condition
from tz_ps_workflow._conditions import (
    THREE_VALUED_FUNCTIONS,
    All,
    Any,
    Not,
    is_three_valued,
    iterate_condition_parts,
)
from tz_ps_workflow._frameworks import OfFramework
from tz_ps_workflow._functions import RUN_FUNCTION_NAME
from tz_ps_workflow._graph import (
    CallStep,
    ForEachStep,
    LoopStep,
    Step,
    StepCall,
    Variable,
    WorkflowGraph,
    has_loop_pass_read,
    iterate_graph_steps,
    iterate_step_values,
)
from tz_ps_workflow._loop_pass import LoopPass
from tz_ps_workflow._loops import OnLimit
from tz_ps_workflow._modules import find_public_module
from tz_ps_workflow._references import Reference
from tz_ps_workflow._type_code import iterate_annotation_imports
from tz_ps_workflow._validation import build_loop_types
from tz_ps_workflow._values import build_written_fields

_NaturalKey: TypeAlias = tuple[tuple[int, int], ...]
_Section: TypeAlias = list[tuple[str, list[str]]]

ANNOTATED: Final = "Annotated"
_TYPING_MODULE: Final = "typing"

_WORKFLOW_MODULE: Final = "tz_ps_workflow"

_LOOP_UNTIL_NAMES: Final = ("Finished", "NextPass", "loop_until")
_FOR_EACH_NAME: Final = "for_each"


def list_import_sections(graph: WorkflowGraph) -> tuple[_Section, _Section]:
    """The standard library's modules, then every other module, each with the names it gives,
    in the order ruff's isort writes them."""
    names_by_module: dict[str, set[str]] = {}
    for module, name in iterate_imported_names(graph):
        names_by_module.setdefault(module, set()).add(name)
    imports = [
        (module, sorted(names_by_module[module], key=_build_member_sort_key))
        for module in sorted(names_by_module, key=_build_module_sort_key)
    ]
    standard = [entry for entry in imports if _is_standard_module(entry[0])]
    return standard, [entry for entry in imports if not _is_standard_module(entry[0])]


def iterate_imported_names(graph: WorkflowGraph) -> Iterator[tuple[str, str]]:
    for _, module, name in iterate_imported_names_by_step(graph):
        yield module, name


def iterate_imported_names_by_step(graph: WorkflowGraph) -> Iterator[tuple[str | None, str, str]]:
    """Each import with the step that needs it, or None where no one step does."""
    for variable in graph.variables:
        for module, name in _iterate_variable_imports(variable):
            yield None, module, name
    for function in graph.functions:
        for parameter in function.parameters:
            for module, name in _iterate_variable_imports(parameter):
                yield None, module, name
    for step in iterate_graph_steps(graph):
        for module, name in _iterate_step_imports(step):
            yield step.step_id, module, name
    yield from _iterate_loop_imports(graph)


def _iterate_variable_imports(variable: Variable) -> Iterator[tuple[str, str]]:
    yield from _iterate_type_import(variable.value_type)
    if variable.framework is not None:
        yield _TYPING_MODULE, ANNOTATED
        yield from _iterate_type_import(OfFramework)
    yield from _iterate_value_imports(variable.default)


def _is_standard_module(module: str) -> bool:
    return module.split(".", 1)[0] in sys.stdlib_module_names


def _iterate_step_imports(step: Step) -> Iterator[tuple[str, str]]:
    if isinstance(step, StepCall):
        yield step.function.__module__, step.function.__name__
    elif isinstance(step, LoopStep):
        yield from _iterate_loop_step_imports(step)
    elif isinstance(step, ForEachStep):
        yield _WORKFLOW_MODULE, _FOR_EACH_NAME
    elif isinstance(step, CallStep):
        yield _WORKFLOW_MODULE, RUN_FUNCTION_NAME
    for value in iterate_step_values(step):
        yield from _iterate_value_imports(value)


def _iterate_loop_step_imports(loop: LoopStep) -> Iterator[tuple[str, str]]:
    yield from ((_WORKFLOW_MODULE, name) for name in _LOOP_UNTIL_NAMES)
    if loop.on_limit is not OnLimit.STOP:
        yield from _iterate_value_imports(loop.on_limit)
    if has_loop_pass_read(loop):
        yield from _iterate_type_import(LoopPass)
    for check in loop.finish_checks:
        if is_three_valued(check.condition):
            yield from _iterate_three_valued_imports(check.condition)


def _iterate_three_valued_imports(condition: Condition | Reference) -> Iterator[tuple[str, str]]:
    for part in iterate_condition_parts(condition):
        if isinstance(part, All | Any | Not):
            function = THREE_VALUED_FUNCTIONS[type(part)]
            yield function.__module__, function.__name__


def _iterate_loop_imports(graph: WorkflowGraph) -> Iterator[tuple[str | None, str, str]]:
    loop_types = build_loop_types(graph)
    for loop_id, annotation in (*loop_types.passed.items(), *loop_types.items.items()):
        for module, name in iterate_annotation_imports(annotation):
            yield loop_id, module, name
    for annotation in loop_types.results.values():
        for module, name in iterate_annotation_imports(annotation):
            yield None, module, name


def _iterate_type_import(value_type: type) -> Iterator[tuple[str, str]]:
    module = find_public_module(value_type)
    if module is not None and module != "builtins":
        yield module, value_type.__name__


def _iterate_value_imports(value: object) -> Iterator[tuple[str, str]]:
    if isinstance(value, Enum | BaseModel | AttributeChange):
        yield from _iterate_type_import(type(value))
    for held in _list_written_values(value):
        yield from _iterate_value_imports(held)


def _list_written_values(value: object) -> list[object]:
    if isinstance(value, BaseModel):
        return list(build_written_fields(value).values())
    if isinstance(value, list):
        return value
    if isinstance(value, dict):
        return [*value, *value.values()]
    return []


def _build_module_sort_key(module: str) -> tuple[_NaturalKey, str]:
    return _build_natural_key(module), module


def _build_member_sort_key(name: str) -> tuple[int, _NaturalKey, str]:
    return _build_member_rank(name), _build_natural_key(name), name


def _build_member_rank(name: str) -> int:
    """Constants, then classes, then the rest, as ruff's ``order-by-type`` sorts them."""
    if len(name) > 1 and name.isupper():
        return 0
    return 1 if name[:1].isupper() else 2


def _build_natural_key(text: str) -> _NaturalKey:
    """Case-blind, with each run of digits compared as a number, as ruff's isort compares."""
    parts = re.findall(r"[0-9]+|[^0-9]", text.lower())
    return tuple((ord("0"), int(part)) if part.isdigit() else (ord(part), 0) for part in parts)
