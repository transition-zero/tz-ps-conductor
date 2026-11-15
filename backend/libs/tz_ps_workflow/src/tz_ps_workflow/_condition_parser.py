from __future__ import annotations

import ast
from typing import Final

from tz_ps_workflow._comparisons import (
    Absolute,
    Comparable,
    Comparison,
    ComparisonOperator,
    Condition,
    Division,
    Equal,
    NotEqual,
    Subtraction,
)
from tz_ps_workflow._conditions import THREE_VALUED_FUNCTIONS, All, Any, Not
from tz_ps_workflow._function_names import FunctionNames
from tz_ps_workflow._names import ABS_NAME
from tz_ps_workflow._references import Reference
from tz_ps_workflow._value_parser import parse_value

_ORDER_OPERATORS: Final[dict[type[ast.cmpop], ComparisonOperator]] = {
    ast.Lt: "<",
    ast.LtE: "<=",
    ast.Gt: ">",
    ast.GtE: ">=",
}
_EQUALITIES: Final[dict[type[ast.cmpop], type[Equal] | type[NotEqual]]] = {
    ast.Eq: Equal,
    ast.NotEq: NotEqual,
}
_ARITHMETIC: Final[dict[type[ast.operator], type[Subtraction] | type[Division]]] = {
    ast.Sub: Subtraction,
    ast.Div: Division,
}
_THREE_VALUED: Final[dict[object, type[All | Any | Not]]] = {
    function: join for join, function in THREE_VALUED_FUNCTIONS.items()
}


def parse_condition(node: ast.expr, names: FunctionNames) -> Condition | Reference:
    # A loop, not a recursion, because a hand edit can chain more `not` than the limit allows.
    negations = 0
    while isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
        negations, node = negations + 1, node.operand
    condition = _parse_unnegated_condition(node, names)
    for _ in range(negations):
        condition = Not(condition)
    return condition


def _parse_unnegated_condition(node: ast.expr, names: FunctionNames) -> Condition | Reference:
    if isinstance(node, ast.BoolOp):
        joined = [parse_condition(value, names) for value in node.values]
        return All(*joined) if isinstance(node.op, ast.And) else Any(*joined)
    if isinstance(node, ast.Compare):
        return _parse_comparison(node, names)
    called = _find_three_valued_join(node, names)
    if isinstance(node, ast.Call) and called is not None:
        return _parse_three_valued_join(node, called, names)
    return _parse_tested_reference(node, names)


def _find_three_valued_join(
    node: ast.expr, names: FunctionNames
) -> type[All] | type[Any] | type[Not] | None:
    imported = names.find_import(node.func) if isinstance(node, ast.Call) else None
    return None if imported is None else _THREE_VALUED.get(imported.value)


def _parse_three_valued_join(
    node: ast.Call, join: type[All] | type[Any] | type[Not], names: FunctionNames
) -> Condition:
    """The count is checked here, because the join's own refusal is no refusal of the parse."""
    is_counted = len(node.args) == 1 if join is Not else len(node.args) > 1
    if node.keywords or not is_counted:
        count = "one condition" if join is Not else "two conditions or more"
        raise names.build_refusal(node, f"{join.__name__}(...) takes {count}, each by position")
    if issubclass(join, Not):
        return Not(parse_condition(node.args[0], names))
    return join(*(_parse_deferred(argument, join, names) for argument in node.args))


def _parse_deferred(
    node: ast.expr, join: type[All] | type[Any], names: FunctionNames
) -> Condition | Reference:
    if not (isinstance(node, ast.Lambda) and _has_no_parameters(node.args)):
        raise names.build_refusal(
            node,
            f"{names.build_code_quote(node)} is not a lambda with no parameter, which "
            f"{join.__name__}(...) takes for each condition",
        )
    return parse_condition(node.body, names)


def _has_no_parameters(parameters: ast.arguments) -> bool:
    held = (parameters.posonlyargs, parameters.args, parameters.kwonlyargs)
    return not any(held) and parameters.vararg is None and parameters.kwarg is None


def _parse_comparison(node: ast.Compare, names: FunctionNames) -> Condition:
    operator = type(node.ops[0])
    if len(node.ops) > 1 or operator not in (*_ORDER_OPERATORS, *_EQUALITIES):
        raise names.build_refusal(
            node,
            f"{names.build_code_quote(node)} is not a comparison of <, <=, >, >=, == or != alone",
        )
    left, right = _parse_sides(node, names)
    if operator in _EQUALITIES:
        return _EQUALITIES[operator](left, right)
    return Comparison(left, _ORDER_OPERATORS[operator], right)


def _parse_sides(node: ast.Compare, names: FunctionNames) -> tuple[object, object]:
    left = _parse_operand(node.left, names)
    right = _parse_operand(node.comparators[0], names)
    _validate_one_read(node, (left, right), names)
    return left, right


def _parse_operand(node: ast.expr, names: FunctionNames) -> object:
    if isinstance(node, ast.BinOp):
        return _parse_arithmetic(node, names)
    if isinstance(node, ast.Call) and _is_abs(node.func, names):
        return _parse_absolute(node, names)
    return parse_value(node, names)


def _parse_arithmetic(node: ast.BinOp, names: FunctionNames) -> object:
    operation = _ARITHMETIC.get(type(node.op))
    if operation is None:
        raise names.build_refusal(
            node, f"{names.build_code_quote(node)} does arithmetic other than -, / and abs"
        )
    sides = (_parse_operand(node.left, names), _parse_operand(node.right, names))
    _validate_one_read(node, sides, names)
    return operation(*sides)


def _parse_absolute(node: ast.Call, names: FunctionNames) -> object:
    if node.keywords or len(node.args) != 1:
        raise names.build_refusal(node, f"{ABS_NAME}(...) takes one value, by position")
    value = _parse_operand(node.args[0], names)
    _validate_one_read(node, (value,), names)
    return Absolute(value)


def _is_abs(node: ast.expr, names: FunctionNames) -> bool:
    """A variable, an import or another local name called ``abs`` hides the built-in."""
    is_named = isinstance(node, ast.Name) and node.id == ABS_NAME
    return is_named and not names.holds_local_name(ABS_NAME) and ABS_NAME not in names.imports


def _validate_one_read(node: ast.expr, values: tuple[object, ...], names: FunctionNames) -> None:
    if not any(isinstance(value, Comparable) for value in values):
        raise names.build_refusal(
            node,
            f"{names.build_code_quote(node)} reads plain values alone, and a comparison or its "
            "arithmetic reads a reference",
        )


def _parse_tested_reference(node: ast.expr, names: FunctionNames) -> Reference:
    value = parse_value(node, names) if isinstance(node, ast.Name | ast.Attribute) else None
    if not isinstance(value, Reference):
        raise names.build_refusal(
            node,
            f"{names.build_code_quote(node)} is not a condition: a reference, a comparison, or "
            "these joined "
            "with and, or and not",
        )
    return value
