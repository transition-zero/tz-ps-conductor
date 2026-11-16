"""Operator chains, an ``if`` header and a return type, laid out as ruff lays them out, which is
not the layout of a call."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Final, TypeAlias

from tz_ps_workflow._layout import (
    INDENT,
    LINE_LENGTH,
    Bracketed,
    Code,
    build_flat_text,
    build_item_lines,
    build_lines,
    build_prefixed_code,
)


@dataclass(frozen=True)
class Operation:
    """Operands joined by one operator. Split, each operand after the first starts its own line
    with the operator."""

    operator: str
    operands: tuple[ConditionCode, ...]


@dataclass(frozen=True)
class Grouped:
    """An operand in parentheses. ``opening`` ends with the bracket, as in ``not (``."""

    opening: str
    inner: ConditionCode

    @property
    def closing(self) -> str:
        return ")"


@dataclass(frozen=True)
class Called:
    """A call of operands, such as ``abs(`` or ``All(``. Split, each operand takes a line of its
    own with a trailing comma."""

    opening: str
    operands: tuple[ConditionCode, ...]

    @property
    def closing(self) -> str:
        return ")"


@dataclass(frozen=True)
class Deferred:
    """A condition as ``lambda: a < b``, which a three-valued join runs only when it needs it."""

    inner: ConditionCode

    @property
    def opening(self) -> str:
        return f"{_LAMBDA}("

    @property
    def closing(self) -> str:
        return ")"


ConditionCode: TypeAlias = str | Bracketed | Operation | Grouped | Called | Deferred
_Group: TypeAlias = Bracketed | Grouped | Called | Deferred
_Segment: TypeAlias = str | _Group

_BARE_OPENINGS: Final = frozenset({"(", "[", "{"})
_LAMBDA: Final = "lambda: "


def build_if_lines(code: ConditionCode, depth: int) -> list[str]:
    indent = INDENT * depth
    flat = f"{indent}if {build_condition_text(code)}:"
    if isinstance(code, str) or len(flat) <= LINE_LENGTH:
        return [flat]
    if isinstance(code, Grouped | Called) or _can_hug(code, depth):
        return _build_hugged_lines(_list_segments(code), depth)
    return [f"{indent}if (", *_build_operation_lines(code, depth + 1, "", ""), f"{indent}):"]


def build_signature_lines(
    name: str, parameters: tuple[Code, ...], returns: ConditionCode = "None"
) -> list[str]:
    """When the return type does not fit after the parameters split, ruff wraps the return
    type, and with no parameter to split, it wraps the return type at once."""
    returns_text = build_condition_text(returns)
    lines = build_lines(Bracketed(f"def {name}(", parameters, f") -> {returns_text}:"), 0)
    if len(lines[-1]) <= LINE_LENGTH:
        return lines
    head = lines[:-1] if parameters else []
    closing = ") -> (" if parameters else f"def {name}() -> ("
    return [*head, closing, *_build_operation_lines(returns, 1, "", ""), "):"]


def build_condition_text(code: ConditionCode) -> str:
    if isinstance(code, Operation):
        return f" {code.operator} ".join(build_condition_text(operand) for operand in code.operands)
    if isinstance(code, Grouped):
        return f"{code.opening}{build_condition_text(code.inner)}{code.closing}"
    if isinstance(code, Called):
        operands = ", ".join(build_condition_text(operand) for operand in code.operands)
        return f"{code.opening}{operands}{code.closing}"
    if isinstance(code, Deferred):
        return f"{_LAMBDA}{build_condition_text(code.inner)}"
    return build_flat_text(code)


def _can_hug(code: ConditionCode, depth: int) -> bool:
    """Whether ruff splits the brackets of the first or last operand in place of wrapping the
    header: only with one operator, and only when each line outside the brackets fits with
    every bracket split."""
    if not (isinstance(code, Operation) and len(code.operands) == 2):
        return False
    first: ConditionCode = code
    last: ConditionCode = code
    while isinstance(first, Operation):
        first = first.operands[0]
    while isinstance(last, Operation):
        last = last.operands[-1]
    if not (_is_hugged_first(first) or _is_group(last)):
        return False
    lines = _list_lines_outside_groups(_list_segments(code), depth)
    return all(len(line) <= LINE_LENGTH for line in lines)


def _list_lines_outside_groups(segments: Sequence[_Segment], depth: int) -> list[str]:
    indent = INDENT * depth
    lines: list[str] = []
    line = f"{indent}if "
    for segment in segments:
        if isinstance(segment, str):
            line += segment
            continue
        lines.append(f"{line}{segment.opening}")
        line = f"{indent}{segment.closing}"
    return [*lines, f"{line}:"]


def _is_hugged_first(code: ConditionCode) -> bool:
    """A ``not (`` and a call such as ``ComponentId(`` start with a word, not a bracket."""
    if not isinstance(code, Grouped | Bracketed):
        return False
    return code.opening in _BARE_OPENINGS and _is_group(code)


def _is_group(code: ConditionCode) -> bool:
    return isinstance(code, Grouped | Called) or (isinstance(code, Bracketed) and bool(code.items))


def _list_segments(code: ConditionCode) -> list[_Segment]:
    if not isinstance(code, Operation):
        return [code]
    segments: list[_Segment] = []
    for index, operand in enumerate(code.operands):
        if index:
            segments.append(f" {code.operator} ")
        segments.extend(_list_segments(operand))
    return segments


def _build_hugged_lines(segments: Sequence[_Segment], depth: int) -> list[str]:
    """Each bracket stays shut when the rest of its line fits, up to the next bracket."""
    indent = INDENT * depth
    lines: list[str] = []
    line = f"{indent}if "
    for index, segment in enumerate(segments):
        flat = segment if isinstance(segment, str) else build_condition_text(segment)
        rest = _build_rest_text(segments[index + 1 :])
        if isinstance(segment, str) or len(line) + len(flat) + len(rest) <= LINE_LENGTH:
            line += flat
            continue
        lines.extend([f"{line}{segment.opening}", *_build_group_lines(segment, depth + 1)])
        line = f"{indent}{segment.closing}"
    return [*lines, f"{line}:"]


def _build_rest_text(segments: Sequence[_Segment]) -> str:
    """The flat text up to the next bracket, which ruff measures as split."""
    text = ""
    for segment in segments:
        if not isinstance(segment, str):
            return f"{text}{segment.opening}"
        text += segment
    return f"{text}:"


def _build_group_lines(group: _Group, depth: int) -> list[str]:
    if isinstance(group, Bracketed):
        return build_item_lines(group, depth)
    if isinstance(group, Called):
        operands = group.operands
        return [line for code in operands for line in _build_operation_lines(code, depth, "", ",")]
    return _build_operation_lines(group.inner, depth, "", "")


def _build_operation_lines(code: ConditionCode, depth: int, prefix: str, suffix: str) -> list[str]:
    """Inside brackets that ruff has split: one line when it fits, else split at its operator."""
    indent = INDENT * depth
    flat = f"{indent}{prefix}{build_condition_text(code)}{suffix}"
    if isinstance(code, str) or len(flat) <= LINE_LENGTH:
        return [flat]
    if isinstance(code, Bracketed):
        return build_lines(build_prefixed_code(code, prefix), depth, suffix)
    if isinstance(code, Grouped | Called | Deferred):
        return _build_split_group_lines(code, depth, prefix, suffix)
    return _build_split_operation_lines(code, depth, prefix, suffix)


def _build_split_group_lines(
    group: Grouped | Called | Deferred, depth: int, prefix: str, suffix: str
) -> list[str]:
    """Ruff hugs a call that a lambda gives, and brackets any other condition of a lambda."""
    if isinstance(group, Deferred) and isinstance(group.inner, Called):
        return _build_operation_lines(group.inner, depth, f"{prefix}{_LAMBDA}", suffix)
    indent = INDENT * depth
    inner = _build_group_lines(group, depth + 1)
    return [f"{indent}{prefix}{group.opening}", *inner, f"{indent}{group.closing}{suffix}"]


def _build_split_operation_lines(
    code: Operation, depth: int, prefix: str, suffix: str
) -> list[str]:
    last = len(code.operands) - 1
    lines: list[str] = []
    for index, operand in enumerate(code.operands):
        operand_prefix = prefix if index == 0 else f"{code.operator} "
        operand_suffix = suffix if index == last else ""
        lines.extend(_build_operation_lines(operand, depth, operand_prefix, operand_suffix))
    return lines
