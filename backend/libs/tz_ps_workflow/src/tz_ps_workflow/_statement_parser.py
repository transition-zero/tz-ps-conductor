from __future__ import annotations

import ast
from collections.abc import Callable
from typing import cast

from tz_ps_workflow._function_names import FunctionNames
from tz_ps_workflow._names import build_output_name
from tz_ps_workflow._parsed import ParsedStatement, ParsedStep
from tz_ps_workflow._step_definition import find_step_definition
from tz_ps_workflow._value_parser import parse_value


def parse_statement(statement: ast.stmt, names: FunctionNames) -> ParsedStatement:
    """Each check of a statement runs in the order of the part it reads, so the first part
    outside the grammar is the one refused."""
    if not isinstance(statement, ast.Expr | ast.Assign):
        raise names.build_refusal(statement, f"{names.build_code_quote(statement)} is not a step")
    target = _find_target(statement, names)
    call = _get_call(statement.value, names)
    _validate_output_name(target, call, names)
    return _parse_step_call(call, names)


def _find_target(statement: ast.Expr | ast.Assign, names: FunctionNames) -> ast.Name | None:
    if isinstance(statement, ast.Expr):
        return None
    target, *others = statement.targets
    if others or not isinstance(target, ast.Name):
        raise names.build_refusal(statement, "a step's output takes one name")
    return target


def _get_call(node: ast.expr, names: FunctionNames) -> ast.Call:
    if not isinstance(node, ast.Call):
        raise names.build_refusal(node, f"{names.build_code_quote(node)} is not a step call")
    return node


def _validate_output_name(target: ast.Name | None, call: ast.Call, names: FunctionNames) -> None:
    """The generated module names a step's output when a step reads it, and only then."""
    step_id = _find_step_id(call)
    if step_id is None:
        return
    expected = build_output_name(step_id)
    if target is not None and target.id != expected:
        raise names.build_refusal(
            target, f"the output of the step {step_id!r} takes the name {expected}"
        )
    _validate_output_is_named(target or call, step_id, names)


def _validate_output_is_named(
    place: ast.Name | ast.Call, step_id: str, names: FunctionNames
) -> None:
    is_named = isinstance(place, ast.Name)
    is_read = build_output_name(step_id) in names.read_names
    if is_read and not is_named:
        raise names.build_refusal(
            place, f"a step reads the output of {step_id!r}, so the generated module names it"
        )
    if is_named and not is_read:
        raise names.build_refusal(
            place,
            f"no step reads the output of {step_id!r}, so the generated module gives it no name",
        )


def _find_step_id(call: ast.Call) -> str | None:
    for keyword in call.keywords:
        if keyword.arg == "id" and isinstance(keyword.value, ast.Constant):
            given = keyword.value.value
            return given if isinstance(given, str) else None
    return None


def _parse_step_call(node: ast.Call, names: FunctionNames) -> ParsedStep:
    function = _get_step_function(node, names)
    _validate_step_keywords(node, names)
    arguments = tuple(parse_value(argument, names) for argument in node.args)
    keywords = [_parse_keyword(keyword, names) for keyword in node.keywords]
    step_id = cast(str, dict(keywords)["id"])
    others = tuple((name, value) for name, value in keywords if name != "id")
    return ParsedStep(node, step_id, function, arguments, others)


def _get_step_function(node: ast.Call, names: FunctionNames) -> Callable[..., object]:
    called = names.find_import(node.func)
    if called is None or find_step_definition(called.value) is None:
        raise names.build_refusal(
            node, f"{names.build_code_quote(node.func)} is not a step that the module imports"
        )
    return cast(Callable[..., object], called.value)


def _validate_step_keywords(node: ast.Call, names: FunctionNames) -> None:
    """An unpacked ``**`` may hide the id, so it is refused before a missing id."""
    unpacked = next((keyword for keyword in node.keywords if keyword.arg is None), None)
    if unpacked is not None:
        raise names.build_refusal(unpacked, "a step call takes no ** argument")
    if not any(keyword.arg == "id" for keyword in node.keywords):
        raise names.build_refusal(node, f"{names.build_code_quote(node)} gives the step no id=")


def _parse_keyword(keyword: ast.keyword, names: FunctionNames) -> tuple[str, object]:
    name = cast(str, keyword.arg)
    if name != "id":
        return name, parse_value(keyword.value, names)
    if not (isinstance(keyword.value, ast.Constant) and isinstance(keyword.value.value, str)):
        raise names.build_refusal(keyword, "a step's id= is a str")
    return name, keyword.value.value
