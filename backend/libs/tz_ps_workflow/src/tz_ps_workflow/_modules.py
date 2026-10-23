from __future__ import annotations

import sys
from collections.abc import Callable
from typing import TypeAlias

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
