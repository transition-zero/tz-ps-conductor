from __future__ import annotations

from dataclasses import dataclass
from typing import Final

from tz_ps_workflow._comparisons import ORDER_OPERATORS, Comparison, Condition
from tz_ps_workflow._conditions import All, Any, Not
from tz_ps_workflow._references import Reference
from tz_ps_workflow._scopes import Scope
from tz_ps_workflow._types import build_type_text, is_assignable
from tz_ps_workflow._values import validate_plain_value, validate_value_type
from tz_ps_workflow.errors import TypeMismatchError

# Exact types, so a bool, which is an int, and an Enum of str have no order.
_ORDERED_FAMILIES: Final = (frozenset({int, float}), frozenset({str}))


@dataclass(frozen=True)
class _Side:
    value: object
    value_type: object
    is_reference: bool


def validate_condition_types(scope: Scope, condition: Condition | Reference, place: str) -> None:
    if isinstance(condition, Comparison):
        _validate_comparison(scope, condition, place)
    elif isinstance(condition, All | Any):
        for joined in condition.conditions:
            validate_condition_types(scope, joined, place)
    elif isinstance(condition, Not):
        validate_condition_types(scope, condition.condition, place)
    elif isinstance(condition, Reference):
        _validate_bool_reference(scope, condition, place)


def _validate_bool_reference(scope: Scope, reference: Reference, place: str) -> None:
    reference_type = scope.get_reference_type(reference, place)
    if not is_assignable(reference_type, bool):
        raise TypeMismatchError(
            f"{place} reads {build_type_text(reference_type)}, which is not bool"
        )


def _validate_comparison(scope: Scope, comparison: Comparison, place: str) -> None:
    left = _build_side(scope, comparison.left, place)
    right = _build_side(scope, comparison.right, place)
    if comparison.operator in ORDER_OPERATORS:
        _validate_order(left, right, place)
    else:
        _validate_equality(left, right, place)


def _build_side(scope: Scope, value: object, place: str) -> _Side:
    if isinstance(value, Reference):
        return _Side(value, scope.get_reference_type(value, place), is_reference=True)
    validate_plain_value(value, place)
    return _Side(value, type(value), is_reference=False)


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
