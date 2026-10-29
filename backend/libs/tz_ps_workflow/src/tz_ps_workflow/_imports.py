from __future__ import annotations

import sys
from collections.abc import Callable, Iterator
from enum import Enum
from typing import TYPE_CHECKING, TypeAlias

if TYPE_CHECKING:
    from tz_ps_workflow._graph import WorkflowGraph

Importable: TypeAlias = type | Callable[..., object]


def is_module_attribute(target: Importable, module: str) -> bool:
    return getattr(sys.modules.get(module), target.__name__, None) is target


def find_public_module(target: Importable) -> str | None:
    """The shortest module path that holds ``target`` under its name, as a package's
    ``__init__`` holds what it re-exports."""
    parts = target.__module__.split(".")
    modules = (".".join(parts[:end]) for end in range(1, len(parts) + 1))
    return next((module for module in modules if is_module_attribute(target, module)), None)


def is_importable(target: Importable) -> bool:
    return target.__module__ != "__main__" and find_public_module(target) is not None


def iterate_imported_names(graph: WorkflowGraph) -> Iterator[tuple[str, str]]:
    for variable in graph.variables:
        yield from _iterate_type_import(variable.value_type)
        yield from _iterate_value_imports(variable.default)
    for call in graph.steps:
        yield call.function.__module__, call.function.__name__
        for value in call.list_values():
            yield from _iterate_value_imports(value)


def _iterate_type_import(value_type: type) -> Iterator[tuple[str, str]]:
    module = find_public_module(value_type)
    if module is not None and module != "builtins":
        yield module, value_type.__name__


def _iterate_value_imports(value: object) -> Iterator[tuple[str, str]]:
    if isinstance(value, Enum):
        yield from _iterate_type_import(type(value))
    elif isinstance(value, tuple | list):
        for member in value:
            yield from _iterate_value_imports(member)
    elif isinstance(value, dict):
        for key, entry in value.items():
            yield from _iterate_value_imports(key)
            yield from _iterate_value_imports(entry)
