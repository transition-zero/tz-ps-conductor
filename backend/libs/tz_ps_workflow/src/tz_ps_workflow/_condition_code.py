from __future__ import annotations

from dataclasses import replace
from typing import Final, override

from tz_ps_workflow._comparisons import Absolute, Comparison, Condition, Division, Subtraction
from tz_ps_workflow._conditions import THREE_VALUED_FUNCTIONS, All, Any, Not, is_three_valued
from tz_ps_workflow._names import (
    ABS_NAME,
    CURRENT_PASS_NAME,
    PASS_NUMBER_NAME,
    build_previous_name,
)
from tz_ps_workflow._operation_layout import Called, ConditionCode, Deferred, Grouped, Operation
from tz_ps_workflow._references import PassNumber, Previous, Reference
from tz_ps_workflow._value_code import build_value_code

_OPERATORS: Final[dict[type, str]] = {Subtraction: "-", Division: "/"}

# How tightly each operator binds, as Python binds it; a value that is no arithmetic binds most.
_PRECEDENCES: Final[dict[type, int]] = {Subtraction: 1, Division: 2}
_ATOM: Final = 3


def build_condition_code(condition: Condition | Reference) -> ConditionCode:
    writer = _ThreeValuedWriter() if is_three_valued(condition) else _TwoValuedWriter()
    return writer.build(condition)


class _TwoValuedWriter:
    def build(self, condition: Condition | Reference) -> ConditionCode:
        if isinstance(condition, Comparison):
            sides = (_build_operand_code(condition.left), _build_operand_code(condition.right))
            return Operation(condition.operator, sides)
        if isinstance(condition, All | Any):
            return self._build_join_code(condition)
        if isinstance(condition, Not):
            return self._build_negation_code(condition)
        return build_value_code(condition)

    def _build_join_code(self, condition: All | Any) -> ConditionCode:
        operator = "and" if isinstance(condition, All) else "or"
        return Operation(operator, tuple(map(self._build_joined_code, condition.conditions)))

    def _build_joined_code(self, condition: Condition | Reference) -> ConditionCode:
        """A join inside a join keeps its parentheses, so ``All(All(a, b), c)`` reads back as
        written."""
        code = self.build(condition)
        return Grouped("(", code) if isinstance(condition, All | Any) else code

    def _build_negation_code(self, condition: Not) -> ConditionCode:
        code = self.build(condition.condition)
        if isinstance(code, str):
            return f"not {code}"
        if isinstance(code, Grouped):
            return replace(code, opening=f"not {code.opening}")
        return Grouped("not (", code)


class _ThreeValuedWriter(_TwoValuedWriter):
    """Calls the functions of ``three_valued``, because Python's ``not``, ``and`` and ``or`` give
    no third value. A join takes each condition as a lambda, so a guard keeps the conditions
    after it from running, as ``and`` and ``or`` do."""

    @override
    def _build_join_code(self, condition: All | Any) -> ConditionCode:
        joined = tuple(Deferred(self.build(operand)) for operand in condition.conditions)
        return Called(_build_call_opening(condition), joined)

    @override
    def _build_negation_code(self, condition: Not) -> ConditionCode:
        return Called(_build_call_opening(condition), (self.build(condition.condition),))


def _build_call_opening(condition: All | Any | Not) -> str:
    return f"{THREE_VALUED_FUNCTIONS[type(condition)].__name__}("


def _build_operand_code(value: object) -> ConditionCode:
    if isinstance(value, Subtraction | Division):
        return _build_arithmetic_code(value)
    if isinstance(value, Absolute):
        return Called(f"{ABS_NAME}(", (_build_operand_code(value.value),))
    if isinstance(value, PassNumber):
        return f"{CURRENT_PASS_NAME}.{PASS_NUMBER_NAME}"
    if isinstance(value, Previous):
        return build_previous_name(value.reference.step_id, value.reference.attributes)
    return build_value_code(value)


def _build_arithmetic_code(value: Subtraction | Division) -> Operation:
    """A run of one operator is one operation, as ruff splits it."""
    operator = _OPERATORS[type(value)]
    precedence = _PRECEDENCES[type(value)]
    left = _build_bound_code(value.left, precedence)
    right = _build_bound_code(value.right, precedence + 1)
    is_run = isinstance(left, Operation) and left.operator == operator
    leading = left.operands if isinstance(left, Operation) and is_run else (left,)
    return Operation(operator, (*leading, right))


def _build_bound_code(value: object, least_precedence: int) -> ConditionCode:
    code = _build_operand_code(value)
    is_looser = _PRECEDENCES.get(type(value), _ATOM) < least_precedence
    return Grouped("(", code) if is_looser else code
