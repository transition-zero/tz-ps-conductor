from __future__ import annotations

import ast
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import cast

from tz_ps_workflow._blocks import StepBlock
from tz_ps_workflow._function_names import FunctionNames
from tz_ps_workflow._import_parser import ImportedName
from tz_ps_workflow._names import build_output_name
from tz_ps_workflow._source import quote_code
from tz_ps_workflow._step_definition import find_step_definition
from tz_ps_workflow._value_parser import parse_value


@dataclass(frozen=True)
class _CallNode:
    node: ast.Call
    called: ImportedName
    step_id: str


def add_parsed_statements(
    statements: Sequence[ast.stmt], block: StepBlock, names: FunctionNames
) -> None:
    for statement in statements:
        _add_parsed_statement(statement, block, names)


def _add_parsed_statement(statement: ast.stmt, block: StepBlock, names: FunctionNames) -> None:
    if not isinstance(statement, ast.Expr | ast.Assign):
        raise names.build_refusal(statement, f"{quote_code(statement)} is not a step")
    target = _find_target(statement, names)
    call = _parse_call(statement.value, names)
    _add_parsed_call(call, block, names)
    expected = build_output_name(call.step_id)
    if target is not None and target.id != expected:
        raise names.build_refusal(
            target, f"the output of the step {call.step_id!r} takes the name {expected}"
        )


def _find_target(statement: ast.Expr | ast.Assign, names: FunctionNames) -> ast.Name | None:
    if isinstance(statement, ast.Expr):
        return None
    target, *others = statement.targets
    if others or not isinstance(target, ast.Name):
        raise names.build_refusal(statement, "a step's output takes one name")
    return target


def _parse_call(node: ast.expr, names: FunctionNames) -> _CallNode:
    if not isinstance(node, ast.Call):
        raise names.build_refusal(node, f"{quote_code(node)} is not a step call")
    called = names.find_import(node.func)
    if called is None or find_step_definition(called.value) is None:
        raise names.build_refusal(
            node, f"{quote_code(node.func)} is not a step that the module imports"
        )
    return _CallNode(node, called, _parse_step_id(node, names))


def _parse_step_id(node: ast.Call, names: FunctionNames) -> str:
    unpacked = next((keyword for keyword in node.keywords if keyword.arg is None), None)
    if unpacked is not None:
        raise names.build_refusal(unpacked, "a step call takes no ** argument")
    given = next((keyword for keyword in node.keywords if keyword.arg == "id"), None)
    if given is None:
        raise names.build_refusal(node, f"{quote_code(node)} gives the step no id=")
    if not (isinstance(given.value, ast.Constant) and isinstance(given.value.value, str)):
        raise names.build_refusal(given, "a step's id= is a str")
    return given.value.value


def _add_parsed_call(call: _CallNode, block: StepBlock, names: FunctionNames) -> None:
    arguments = [parse_value(argument, names) for argument in call.node.args]
    keywords = {
        cast(str, keyword.arg): parse_value(keyword.value, names)
        for keyword in call.node.keywords
        if keyword.arg != "id"
    }
    step = cast(Callable[..., object], call.called.value)
    block.add_step(call.step_id, step, *arguments, **keywords)
