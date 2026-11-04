from __future__ import annotations

from dataclasses import replace

from tz_ps_workflow._comparisons import Comparison, Condition
from tz_ps_workflow._conditions import All, Any, Not
from tz_ps_workflow._operation_layout import ConditionCode, Grouped, Operation
from tz_ps_workflow._references import Reference
from tz_ps_workflow._value_code import build_value_code


def build_condition_code(condition: Condition | Reference) -> ConditionCode:
    if isinstance(condition, Comparison):
        sides = (build_value_code(condition.left), build_value_code(condition.right))
        return Operation(condition.operator, sides)
    if isinstance(condition, All | Any):
        operator = "and" if isinstance(condition, All) else "or"
        return Operation(operator, tuple(map(_build_joined_code, condition.conditions)))
    if isinstance(condition, Not):
        return _build_negation_code(build_condition_code(condition.condition))
    return build_value_code(condition)


def _build_joined_code(condition: Condition | Reference) -> ConditionCode:
    """A join inside a join keeps its parentheses, so ``All(All(a, b), c)`` reads back as
    written."""
    code = build_condition_code(condition)
    return Grouped("(", code) if isinstance(condition, All | Any) else code


def _build_negation_code(code: ConditionCode) -> ConditionCode:
    if isinstance(code, str):
        return f"not {code}"
    if isinstance(code, Grouped):
        return replace(code, opening=f"not {code.opening}")
    return Grouped("not (", code)
