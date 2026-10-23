from __future__ import annotations

import re
import sys
from collections.abc import Callable, Iterator
from enum import Enum
from typing import TYPE_CHECKING, TypeAlias

if TYPE_CHECKING:
    from tz_ps_workflow._graph import WorkflowGraph

Importable: TypeAlias = type | Callable[..., object]
_NaturalKey: TypeAlias = tuple[tuple[int, int], ...]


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
