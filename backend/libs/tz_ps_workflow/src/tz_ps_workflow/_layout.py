from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, replace
from typing import Final, TypeAlias

LINE_LENGTH: Final = 100
INDENT: Final = "    "


@dataclass(frozen=True)
class Bracketed:
    """Code that is one line when it fits, else one item on each line with a trailing comma.
    ``opening`` holds what goes before the bracket, such as ``load_output = load(``."""

    opening: str
    items: tuple[Code, ...]
    closing: str
    is_one_tuple: bool = False


@dataclass(frozen=True)
class Entry:
    """A dict entry. As ruff does, it splits its value when the key fits on the line, else its
    key, with the value after the key's closing bracket."""

    key: ValueCode
    value: ValueCode


@dataclass(frozen=True)
class Assignment:
    """``target = value``. As ruff does, it wraps the value in parentheses, one level
    deeper, when the line up to the value's first bracket does not fit and every line of the
    wrapped layout fits."""

    target: str
    value: ValueCode


ValueCode: TypeAlias = str | Bracketed
Code: TypeAlias = str | Bracketed | Entry | Assignment


def build_lines(code: Code, depth: int, suffix: str = "") -> list[str]:
    flat = f"{INDENT * depth}{build_flat_text(code)}{suffix}"
    if isinstance(code, str) or len(flat) <= LINE_LENGTH:
        return [flat]
    if isinstance(code, Entry):
        return _build_entry_lines(code, depth, suffix)
    if isinstance(code, Assignment):
        return _build_assignment_lines(code, depth, suffix)
    if not code.items:
        return [flat]
    return [*_build_opening_lines(code, depth), f"{INDENT * depth}{code.closing}{suffix}"]


def build_flat_text(code: Code) -> str:
    if isinstance(code, str):
        return code
    if isinstance(code, Entry):
        return f"{build_flat_text(code.key)}: {build_flat_text(code.value)}"
    if isinstance(code, Assignment):
        return f"{code.target} = {build_flat_text(code.value)}"
    inner = ", ".join(build_flat_text(item) for item in code.items)
    return f"{code.opening}{inner}{',' if code.is_one_tuple else ''}{code.closing}"


def build_signature_lines(name: str, parameters: tuple[Code, ...]) -> list[str]:
    flat = f"def {name}() -> None:"
    if parameters or len(flat) <= LINE_LENGTH:
        return build_lines(Bracketed(f"def {name}(", parameters, ") -> None:"), 0)
    # With no parameter to split, ruff wraps the return type.
    return [f"def {name}() -> (", f"{INDENT}None", "):"]


def build_import_lines(module: str, names: Sequence[str]) -> list[str]:
    flat = f"from {module} import {', '.join(names)}"
    if len(flat) <= LINE_LENGTH:
        return [flat]
    return build_lines(Bracketed(f"from {module} import (", tuple(names), ")"), 0)


def build_item_lines(code: Bracketed, depth: int) -> list[str]:
    return [line for item in code.items for line in build_lines(item, depth, ",")]


def _build_opening_lines(code: Bracketed, depth: int) -> list[str]:
    return [f"{INDENT * depth}{code.opening}", *build_item_lines(code, depth + 1)]


def _build_entry_lines(entry: Entry, depth: int, suffix: str) -> list[str]:
    key = build_flat_text(entry.key)
    if isinstance(entry.key, str) or _is_value_split_enough(entry, depth):
        return build_lines(build_prefixed_code(entry.value, f"{key}: "), depth, suffix)
    value = build_prefixed_code(entry.value, f"{entry.key.closing}: ")
    return [*_build_opening_lines(entry.key, depth), *build_lines(value, depth, suffix)]


def _build_assignment_lines(assignment: Assignment, depth: int, suffix: str) -> list[str]:
    value = build_prefixed_code(assignment.value, f"{assignment.target} = ")
    if not _is_wrap_needed(assignment, depth):
        return build_lines(value, depth, suffix)
    return [
        f"{INDENT * depth}{assignment.target} = (",
        *build_lines(assignment.value, depth + 1),
        f"{INDENT * depth}){suffix}",
    ]


def _is_wrap_needed(assignment: Assignment, depth: int) -> bool:
    if isinstance(assignment.value, Bracketed):
        head = f"{INDENT * depth}{assignment.target} = {assignment.value.opening}"
        if len(head) <= LINE_LENGTH:
            return False
    wrapped = [
        f"{INDENT * depth}{assignment.target} = (",
        *build_lines(assignment.value, depth + 1),
    ]
    return all(len(line) <= LINE_LENGTH for line in wrapped)


def _is_value_split_enough(entry: Entry, depth: int) -> bool:
    if isinstance(entry.value, str) or not entry.value.items:
        return False
    head = f"{INDENT * depth}{build_flat_text(entry.key)}: {entry.value.opening}"
    return len(head) <= LINE_LENGTH


def build_prefixed_code(code: ValueCode, prefix: str) -> ValueCode:
    if isinstance(code, str):
        return f"{prefix}{code}"
    return replace(code, opening=f"{prefix}{code.opening}")
