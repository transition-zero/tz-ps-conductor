from __future__ import annotations

import ast
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass

from tz_ps_workflow._names import find_output_step_id, parse_pass_name


@dataclass(frozen=True)
class ConditionNames:
    """The name of the condition on each line of a run's generated module, which ``filename``
    names, so an error that a condition raises can name it."""

    filename: str
    names_by_line: Mapping[int, str]

    def find_condition_name(self, error: BaseException) -> str | None:
        """The condition that raised ``error`` itself, and not a step that it called."""
        traceback = error.__traceback__
        while traceback is not None and traceback.tb_next is not None:
            traceback = traceback.tb_next
        if traceback is None or traceback.tb_frame.f_code.co_filename != self.filename:
            return None
        return self.names_by_line.get(traceback.tb_lineno)


def build_module_filename(workflow_name: str) -> str:
    return f"<workflow {workflow_name}>"


def build_condition_names(workflow_name: str, text: str) -> ConditionNames:
    """``text`` is the generated module, so each condition's ``if`` is where the generator
    writes it."""
    names: dict[int, str] = {}
    for function in ast.parse(text).body:
        if isinstance(function, ast.FunctionDef):
            for statement in _iterate_ifs(function.body):
                name = _build_condition_name(statement, function.name)
                names.update(dict.fromkeys(_list_lines(statement.test), name))
    return ConditionNames(build_module_filename(workflow_name), names)


def _iterate_ifs(statements: Sequence[ast.stmt]) -> Iterator[ast.If]:
    for statement in statements:
        if isinstance(statement, ast.If):
            yield statement
            yield from _iterate_ifs([*statement.body, *statement.orelse])


def _build_condition_name(statement: ast.If, function_name: str) -> str:
    """An ``if`` with no ``else`` is a loop test; each branch of a condition ends by giving the
    condition's output, which names it."""
    if not statement.orelse:
        return f"the loop test of {parse_pass_name(function_name)!r}"
    given = statement.body[-1]
    assert isinstance(given, ast.Assign) and isinstance(given.targets[0], ast.Name)
    return f"the condition {find_output_step_id(given.targets[0].id)!r}"


def _list_lines(node: ast.expr) -> range:
    return range(node.lineno, (node.end_lineno or node.lineno) + 1)
