from __future__ import annotations

import re
from collections.abc import Iterator
from enum import Enum
from typing import Final, TypeAlias

from pydantic import BaseModel

from tz_ps_workflow._changes import AttributeChange
from tz_ps_workflow._graph import (
    ForEachStep,
    LoopUntilStep,
    Step,
    StepCall,
    WorkflowGraph,
    iterate_loops,
    iterate_step_values,
    iterate_steps,
)
from tz_ps_workflow._loops import OnLimit
from tz_ps_workflow._modules import find_public_module
from tz_ps_workflow._type_code import iterate_annotation_imports
from tz_ps_workflow._validation import build_loop_shapes
from tz_ps_workflow._values import build_written_fields

_NaturalKey: TypeAlias = tuple[tuple[int, int], ...]

_WORKFLOW_MODULE: Final = "tz_ps_workflow"
_LOOP_UNTIL_NAMES: Final = ("Finished", "NextPass", "loop_until")
_FOR_EACH_NAMES: Final = ("for_each",)


def list_imports(graph: WorkflowGraph) -> list[tuple[str, list[str]]]:
    """Each module and the names it gives, in the order ruff's isort writes them."""
    names_by_module: dict[str, set[str]] = {}
    for module, name in iterate_imported_names(graph):
        names_by_module.setdefault(module, set()).add(name)
    return [
        (module, sorted(names_by_module[module], key=_build_member_sort_key))
        for module in sorted(names_by_module, key=_build_module_sort_key)
    ]


def iterate_imported_names(graph: WorkflowGraph) -> Iterator[tuple[str, str]]:
    for variable in graph.variables:
        yield from _iterate_type_import(variable.value_type)
        yield from _iterate_value_imports(variable.default)
    for step in iterate_steps(graph.steps):
        yield from _iterate_step_imports(step)
    yield from _iterate_loop_imports(graph)


def _iterate_step_imports(step: Step) -> Iterator[tuple[str, str]]:
    if isinstance(step, StepCall):
        yield step.function.__module__, step.function.__name__
    elif isinstance(step, LoopUntilStep) and step.on_limit is not OnLimit.STOP:
        yield from _iterate_value_imports(step.on_limit)
    for value in iterate_step_values(step):
        yield from _iterate_value_imports(value)


def _iterate_loop_imports(graph: WorkflowGraph) -> Iterator[tuple[str, str]]:
    loops = list(iterate_loops(graph.steps))
    for loop_class, names in ((LoopUntilStep, _LOOP_UNTIL_NAMES), (ForEachStep, _FOR_EACH_NAMES)):
        if any(isinstance(loop, loop_class) for loop in loops):
            yield from ((_WORKFLOW_MODULE, name) for name in names)
    shapes = build_loop_shapes(graph)
    for annotation in (*shapes.loop_types.values(), *shapes.item_types.values()):
        yield from iterate_annotation_imports(annotation)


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
