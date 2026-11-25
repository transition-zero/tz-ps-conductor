from __future__ import annotations

from dataclasses import dataclass
from typing import Final

from tz_ps_workflow._comparisons import (
    ORDER_OPERATORS,
    Absolute,
    Arithmetic,
    Comparable,
    Comparison,
    Condition,
    Division,
    Subtraction,
)
from tz_ps_workflow._conditions import All, Any, Not
from tz_ps_workflow._references import PassNumber, PassRead, Previous, Reference
from tz_ps_workflow._scopes import Scope
from tz_ps_workflow._types import build_type_text, is_assignable
from tz_ps_workflow._values import validate_plain_value, validate_value_type
from tz_ps_workflow.errors import (
    PassReadOutsideLoopTestError,
    PreviousNotRecordedError,
    TypeMismatchError,
)

# Exact types, so a bool, which is an int, and an Enum of str have no order.
_ORDERED_FAMILIES: Final = (frozenset({int, float}), frozenset({str}))
_NUMBERS: Final = _ORDERED_FAMILIES[0]


@dataclass(frozen=True)
class ConditionScope:
    """What a condition at ``place`` reads. ``recorded`` is None unless the condition is a
    loop test, and then holds each RECORD step of its body, whose pass before
    ``Previous(...)`` reads from its record."""

    scope: Scope
    place: str
    recorded: frozenset[str] | None = None


@dataclass(frozen=True)
class _Side:
    value: object
    value_type: object
    is_reference: bool


def validate_condition_types(within: ConditionScope, condition: Condition | Reference) -> None:
    if isinstance(condition, Comparison):
        _validate_comparison(within, condition)
    elif isinstance(condition, All | Any):
        for joined in condition.conditions:
            validate_condition_types(within, joined)
    elif isinstance(condition, Not):
        validate_condition_types(within, condition.condition)
    elif isinstance(condition, Reference):
        _validate_bool_reference(within, condition)


def _validate_bool_reference(within: ConditionScope, reference: Reference) -> None:
    reference_type = within.scope.get_reference_type(reference, within.place)
    if not is_assignable(reference_type, bool):
        raise TypeMismatchError(
            f"{within.place} reads {build_type_text(reference_type)}, which is not bool"
        )


def _validate_comparison(within: ConditionScope, comparison: Comparison) -> None:
    left = _build_side(within, comparison.left)
    right = _build_side(within, comparison.right)
    if comparison.operator in ORDER_OPERATORS:
        _validate_order(left, right, within.place)
    else:
        _validate_equality(left, right, within.place)


def _build_side(within: ConditionScope, value: object) -> _Side:
    if isinstance(value, Comparable):
        return _Side(value, _get_operand_type(within, value), is_reference=True)
    validate_plain_value(value, within.place)
    return _Side(value, type(value), is_reference=False)


def _get_operand_type(within: ConditionScope, value: object) -> object:
    if isinstance(value, Reference):
        return within.scope.get_reference_type(value, within.place)
    if isinstance(value, PassNumber | Previous):
        return _get_pass_read_type(within, value)
    if isinstance(value, Subtraction | Division | Absolute):
        return _get_arithmetic_type(within, value)
    validate_plain_value(value, within.place)
    return type(value)


def _get_arithmetic_type(within: ConditionScope, value: Arithmetic) -> object:
    if isinstance(value, Absolute):
        return _get_number_type(within, value.value)
    left, right = (_get_number_type(within, side) for side in (value.left, value.right))
    return int if isinstance(value, Subtraction) and left is right is int else float


def _get_number_type(within: ConditionScope, value: object) -> object:
    value_type = _get_operand_type(within, value)
    if value_type not in _NUMBERS:
        raise TypeMismatchError(
            f"{within.place} does arithmetic on {build_type_text(value_type)}, and -, / and abs "
            "take an int or a float"
        )
    return value_type


def _get_pass_read_type(within: ConditionScope, read: PassRead) -> object:
    recorded = _validate_in_loop_test(within, read)
    if isinstance(read, PassNumber):
        return int
    read_type = within.scope.get_reference_type(read.reference, within.place)
    _validate_recorded(within.place, read, recorded)
    return read_type


def _validate_in_loop_test(within: ConditionScope, read: PassRead) -> frozenset[str]:
    """Answers the RECORD steps of the loop body."""
    if within.recorded is None:
        raise PassReadOutsideLoopTestError(
            f"{within.place} reads {build_pass_read_text(read)}, which only the test of a loop, "
            "set_finished_when, can read"
        )
    return within.recorded


def _validate_recorded(place: str, read: Previous, recorded: frozenset[str]) -> None:
    if read.reference.step_id not in recorded:
        raise PreviousNotRecordedError(
            f"{place} reads {build_pass_read_text(read)}, and {read.reference.step_id!r} is not a "
            "RECORD step of the loop body, so its pass before keeps no record"
        )


def build_pass_read_text(read: PassRead) -> str:
    if isinstance(read, PassNumber):
        return "PassNumber()"
    fields = "".join(f".{name}" for name in read.reference.attributes)
    return f"Previous(Output({read.reference.step_id!r}){fields})"


def _validate_order(left: _Side, right: _Side, place: str) -> None:
    family = _find_ordered_family(left.value_type)
    if family is None or family != _find_ordered_family(right.value_type):
        raise TypeMismatchError(
            f"{place} orders {build_type_text(left.value_type)} and "
            f"{build_type_text(right.value_type)}, and an order needs two numbers or two strings"
        )


def _find_ordered_family(value_type: object) -> frozenset[type] | None:
    return next((family for family in _ORDERED_FAMILIES if value_type in family), None)


def _validate_equality(left: _Side, right: _Side, place: str) -> None:
    if left.is_reference and right.is_reference:
        _validate_comparable_references(left.value_type, right.value_type, place)
        return
    reference, plain = (left, right) if left.is_reference else (right, left)
    validate_value_type(plain.value, reference.value_type, place)


def _validate_comparable_references(left: object, right: object, place: str) -> None:
    if not (is_assignable(left, right) or is_assignable(right, left)):
        raise TypeMismatchError(
            f"{place} compares {build_type_text(left)} with {build_type_text(right)}, which are "
            "not of one type"
        )
