from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Final, TypeAlias

_LINE_LENGTH: Final = 100
_INDENT: Final = "    "


@dataclass(frozen=True)
class Bracketed:
    """Code that is one line when it fits, else one item on each line with a trailing comma.
    ``opening`` holds what goes before the bracket, such as ``load_output = load(``."""

    opening: str
    items: tuple[Code, ...]
    closing: str
    is_one_tuple: bool = False


Code: TypeAlias = str | Bracketed


def build_lines(code: Code, depth: int, suffix: str = "") -> list[str]:
    indent = _INDENT * depth
    flat = f"{indent}{build_flat_text(code)}{suffix}"
    if isinstance(code, str) or not code.items or len(flat) <= _LINE_LENGTH:
        return [flat]
    items = [line for item in code.items for line in build_lines(item, depth + 1, ",")]
    return [f"{indent}{code.opening}", *items, f"{indent}{code.closing}{suffix}"]


def build_flat_text(code: Code) -> str:
    if isinstance(code, str):
        return code
    inner = ", ".join(build_flat_text(item) for item in code.items)
    return f"{code.opening}{inner}{',' if code.is_one_tuple else ''}{code.closing}"


def build_import_lines(module: str, names: Sequence[str]) -> list[str]:
    flat = f"from {module} import {', '.join(names)}"
    if len(flat) <= _LINE_LENGTH:
        return [flat]
    return build_lines(Bracketed(f"from {module} import (", tuple(names), ")"), 0)
