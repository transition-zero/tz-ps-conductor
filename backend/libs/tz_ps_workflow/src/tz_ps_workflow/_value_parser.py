from __future__ import annotations

import ast
import math
from collections.abc import Callable
from enum import Enum
from typing import Final, TypeIs

from pydantic import BaseModel, ValidationError
from tz_ps_models import NetworkRef

from tz_ps_workflow._changes import AttributeChange
from tz_ps_workflow._function_names import FunctionNames
from tz_ps_workflow._names import CURRENT_PASS_NAME, PASS_NUMBER_NAME
from tz_ps_workflow._references import (
    PassNumber,
    Previous,
    ReadsFields,
    Reference,
)

_CONSTANT_TYPES: Final = (type(None), bool, int, float, str)


def parse_value(node: ast.expr, names: FunctionNames) -> object:
    parser = _VALUE_PARSERS.get(type(node))
    if parser is None:
        raise names.build_refusal(
            node, f"{names.build_code_quote(node)} is not a value of a generated module"
        )
    return parser(node, names)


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


def _parse_tuple(node: ast.Tuple, names: FunctionNames) -> tuple[object, ...]:
    return tuple(parse_value(element, names) for element in node.elts)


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


def _parse_name(node: ast.Name, names: FunctionNames) -> Reference | Previous:
    found = names.find_reference(node.id)
    reference = names.previous_reads.get(node.id) if found is None else found
    if reference is None:
        raise names.build_refusal(
            node,
            f"{node.id} names no variable, step output, loop input or read of the pass before "
            "of this function",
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
    if _is_current_pass(node.value, names):
        return _parse_pass_field(node, names)
    return _parse_output_field(node, parse_value(node.value, names), names)


def _is_current_pass(node: ast.expr, names: FunctionNames) -> bool:
    return names.has_current_pass and isinstance(node, ast.Name) and node.id == CURRENT_PASS_NAME


def _parse_pass_field(node: ast.Attribute, names: FunctionNames) -> PassNumber:
    if node.attr != PASS_NUMBER_NAME:
        raise names.build_refusal(
            node, f"a test reads {CURRENT_PASS_NAME}.{PASS_NUMBER_NAME} alone of the pass"
        )
    return PassNumber()


def _parse_output_field(node: ast.Attribute, base: object, names: FunctionNames) -> ReadsFields:
    if not isinstance(base, ReadsFields) or node.attr.startswith("_"):
        raise names.build_refusal(
            node,
            f"{names.build_code_quote(node)} is not a public field of a step output, nor an Enum "
            "member",
        )
    return base._build_field_read(node.attr)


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
    ast.Tuple: _parse_tuple,
    ast.Dict: _parse_dict,
    ast.Name: _parse_name,
    ast.Attribute: _parse_attribute,
    ast.Call: _parse_call,
}
