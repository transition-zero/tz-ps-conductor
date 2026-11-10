from __future__ import annotations

import ast
from typing import Final, TypeIs

from tz_ps_workflow._function_names import FunctionNames
from tz_ps_workflow._names import CURRENT_PASS_NAME
from tz_ps_workflow._references import Output, Previous

_PREVIOUS_METHOD: Final = "previous"


def parse_previous_reads(function: ast.FunctionDef, names: FunctionNames) -> dict[str, Previous]:
    """Each ``previous_wind_mw = current_pass.previous("wind-mw")`` at the top level of a pass
    function, by its name. The comparison with the generated module reads where each stands."""
    reads: dict[str, Previous] = {}
    for statement in function.body:
        found = find_previous_read(statement, names)
        if found is not None:
            target, call = found
            reads[target.id] = _parse_previous_call(call, names)
    return reads


def find_previous_read(
    statement: ast.stmt, names: FunctionNames
) -> tuple[ast.Name, ast.Call] | None:
    if not (names.has_current_pass and isinstance(statement, ast.Assign)):
        return None
    target, call = statement.targets[0], statement.value
    if len(statement.targets) > 1 or not isinstance(target, ast.Name):
        return None
    return (target, call) if _is_previous_call(call) else None


def _is_previous_call(node: ast.expr) -> TypeIs[ast.Call]:
    if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Attribute):
        return False
    owner = node.func.value
    is_owner = isinstance(owner, ast.Name) and owner.id == CURRENT_PASS_NAME
    return is_owner and node.func.attr == _PREVIOUS_METHOD


def _parse_previous_call(call: ast.Call, names: FunctionNames) -> Previous:
    texts = [
        argument.value
        for argument in call.args
        if isinstance(argument, ast.Constant) and isinstance(argument.value, str)
    ]
    if call.keywords or not texts or len(texts) < len(call.args):
        raise names.build_refusal(
            call,
            f"{CURRENT_PASS_NAME}.{_PREVIOUS_METHOD}(...) takes the id of a step, then the name "
            "of each field, each a str",
        )
    step_id, *attributes = texts
    return Previous(Output(step_id, tuple(attributes)))
