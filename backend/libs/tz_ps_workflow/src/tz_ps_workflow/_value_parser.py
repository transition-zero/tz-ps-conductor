from __future__ import annotations

import ast
import math
from collections.abc import Callable
from enum import Enum
from typing import Final, TypeIs

from pydantic import BaseModel, ValidationError
from tz_ps_models import NetworkRef

from tz_ps_workflow._changes import AttributeChange
from tz_ps_workflow._comparisons import Comparison, ComparisonOperator, Condition, Equal, NotEqual
from tz_ps_workflow._conditions import All, Any, Not
from tz_ps_workflow._function_names import FunctionNames
from tz_ps_workflow._references import Output, Reference

_CONSTANT_TYPES: Final = (type(None), bool, int, float, str)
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


def parse_value(node: ast.expr, names: FunctionNames) -> object:
    parser = _VALUE_PARSERS.get(type(node))
    if parser is None:
        raise names.build_refusal(
            node, f"{names.build_code_quote(node)} is not a value of a generated module"
        )
    return parser(node, names)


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
    return _parse_tested_reference(node, names)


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
    left = parse_value(node.left, names)
    right = parse_value(node.comparators[0], names)
    if not (isinstance(left, Reference) or isinstance(right, Reference)):
        raise names.build_refusal(
            node,
            f"{names.build_code_quote(node)} compares two plain values, and a side of a "
            "comparison is a reference",
        )
    return left, right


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


def _parse_constant(node: ast.Constant, names: FunctionNames) -> object:
    value = node.value
    if type(value) not in _CONSTANT_TYPES or (
        isinstance(value, float) and not math.isfinite(value)
    ):
        raise names.build_refusal(
            node,
            f"{names.build_code_quote(node)} is not None, a bool, an int, a finite float or a str",
        )
    return value


def _parse_negative(node: ast.UnaryOp, names: FunctionNames) -> object:
    if not (isinstance(node.op, ast.USub) and isinstance(node.operand, ast.Constant)):
        raise names.build_refusal(
            node, f"{names.build_code_quote(node)} is not a value of a generated module"
        )
    number = _parse_constant(node.operand, names)
    if isinstance(number, bool) or not isinstance(number, int | float):
        raise names.build_refusal(
            node, f"{names.build_code_quote(node)} negates something other than a number"
        )
    return -number


def _parse_list(node: ast.List, names: FunctionNames) -> list[object]:
    return [parse_value(element, names) for element in node.elts]


def _parse_dict(node: ast.Dict, names: FunctionNames) -> dict[object, object]:
    entries = [
        (_parse_key(key, value, names), parse_value(value, names))
        for key, value in zip(node.keys, node.values, strict=True)
    ]
    try:
        return dict(entries)
    except TypeError as error:
        raise names.build_refusal(
            node, f"{names.build_code_quote(node)} has a key that is not hashable"
        ) from error


def _parse_key(key: ast.expr | None, value: ast.expr, names: FunctionNames) -> object:
    if key is None:
        raise names.build_refusal(value, "a dict of a generated module unpacks no other dict")
    return parse_value(key, names)


def _parse_name(node: ast.Name, names: FunctionNames) -> Reference:
    reference = names.find_reference(node.id)
    if reference is None:
        raise names.build_refusal(
            node, f"{node.id} names no variable, step output or loop input of this function"
        )
    return reference


def _parse_attribute(node: ast.Attribute, names: FunctionNames) -> object:
    innermost, *outer = _list_attribute_chain(node)
    value = _parse_innermost_attribute(innermost, names)
    for part in outer:
        value = _parse_output_field(part, value, names)
    return value


def _list_attribute_chain(node: ast.Attribute) -> list[ast.Attribute]:
    """Walks the chain in a loop, because a hand edit can chain more fields than the recursion
    limit allows."""
    chain = [node]
    while isinstance(chain[-1].value, ast.Attribute):
        chain.append(chain[-1].value)
    return chain[::-1]


def _parse_innermost_attribute(node: ast.Attribute, names: FunctionNames) -> object:
    imported = names.find_import(node.value)
    if imported is not None and _is_enum(imported.value):
        return _parse_member(node, imported.value, names)
    return _parse_output_field(node, parse_value(node.value, names), names)


def _parse_output_field(node: ast.Attribute, base: object, names: FunctionNames) -> Output:
    if not isinstance(base, Output) or node.attr.startswith("_"):
        raise names.build_refusal(
            node,
            f"{names.build_code_quote(node)} is not a public field of a step output, nor an Enum "
            "member",
        )
    return Output(base.step_id, (*base.attributes, node.attr))


def _parse_member(node: ast.Attribute, enum: type[Enum], names: FunctionNames) -> Enum:
    member = enum.__members__.get(node.attr)
    if member is None:
        raise names.build_refusal(node, f"{enum.__name__} has no member {node.attr}")
    return member


def _parse_call(node: ast.Call, names: FunctionNames) -> object:
    imported = names.find_import(node.func)
    called = None if imported is None else imported.value
    if isinstance(called, type) and issubclass(called, BaseModel):
        return _parse_model(node, called, names)
    if isinstance(called, type) and issubclass(called, AttributeChange):
        return _parse_change(node, called, names)
    raise names.build_refusal(
        node,
        f"{names.build_code_quote(node)} is not a value: a value calls NetworkRef, a model, Set, "
        "Add or Scale alone",
    )


def _parse_change(
    node: ast.Call, change: type[AttributeChange], names: FunctionNames
) -> AttributeChange:
    if len(node.args) != 1 or node.keywords:
        raise names.build_refusal(node, f"{change.__name__}(...) takes one value")
    return change(parse_value(node.args[0], names))


def _parse_model(node: ast.Call, model: type[BaseModel], names: FunctionNames) -> BaseModel:
    fields = _parse_fields(node, model, names)
    try:
        return model.model_validate(fields)
    except ValidationError as error:
        problems = "; ".join(problem["msg"] for problem in error.errors())
        raise names.build_refusal(
            node, f"{model.__name__}(...) refuses its fields: {problems}"
        ) from error


def _parse_fields(
    node: ast.Call, model: type[BaseModel], names: FunctionNames
) -> dict[str, object]:
    call = f"{model.__name__}(...)"
    if node.args:
        raise names.build_refusal(node, f"{call} takes each field by its keyword")
    parse_field = _parse_text if model is NetworkRef else parse_value
    return {
        _parse_field_name(keyword, call, names): parse_field(keyword.value, names)
        for keyword in node.keywords
    }


def _parse_field_name(keyword: ast.keyword, call: str, names: FunctionNames) -> str:
    if keyword.arg is None:
        raise names.build_refusal(keyword, f"{call} takes each field by its keyword")
    return keyword.arg


def _parse_text(node: ast.expr, names: FunctionNames) -> str:
    if not (isinstance(node, ast.Constant) and isinstance(node.value, str)):
        raise names.build_refusal(node, "a field of NetworkRef(...) holds a str")
    return node.value


def _is_enum(value: object) -> TypeIs[type[Enum]]:
    return isinstance(value, type) and issubclass(value, Enum)


_VALUE_PARSERS: Final[dict[type[ast.expr], Callable[..., object]]] = {
    ast.Constant: _parse_constant,
    ast.UnaryOp: _parse_negative,
    ast.List: _parse_list,
    ast.Dict: _parse_dict,
    ast.Name: _parse_name,
    ast.Attribute: _parse_attribute,
    ast.Call: _parse_call,
}
