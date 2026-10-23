from __future__ import annotations

import ast
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from inspect import Parameter
from typing import Final

from tz_ps_workflow._function_names import FunctionNames
from tz_ps_workflow._graph import WorkflowGraph
from tz_ps_workflow._import_parser import ImportedName
from tz_ps_workflow._names import parse_python_name
from tz_ps_workflow._source import Source
from tz_ps_workflow._statement_parser import add_parsed_statements
from tz_ps_workflow._value_parser import parse_value
from tz_ps_workflow._workflow_builder import WorkflowBuilder

_BUILT_IN_TYPES: Final[Mapping[str, type]] = {"bool": bool, "int": int, "float": float, "str": str}


class _ParsedWorkflow(WorkflowBuilder):
    @property
    def graph(self) -> WorkflowGraph:
        return self._graph


@dataclass(frozen=True)
class _Parameter:
    node: ast.arg
    default: ast.expr | None


def parse_workflow(
    source: Source, imports: Mapping[str, ImportedName], functions: Sequence[ast.FunctionDef]
) -> WorkflowGraph:
    """Builds the graph with the builder's own calls, so a hand edit meets the builder's
    checks and errors."""
    entry = functions[0]
    parameters = _list_parameters(source, entry)
    variables = frozenset(parameter.node.arg for parameter in parameters)
    names = FunctionNames(source, imports, variables)
    workflow = _ParsedWorkflow(parse_python_name(entry.name))
    for parameter in parameters:
        _add_parsed_variable(workflow, parameter, names)
    add_parsed_statements(_list_steps(entry), workflow, names)
    return workflow.graph


def _list_parameters(source: Source, entry: ast.FunctionDef) -> list[_Parameter]:
    arguments = entry.args
    if arguments.posonlyargs or arguments.vararg or arguments.kwonlyargs or arguments.kwarg:
        raise source.build_refusal(
            entry, "each variable of a generated module is a plain parameter of its entry function"
        )
    undefaulted = len(arguments.args) - len(arguments.defaults)
    defaults: list[ast.expr | None] = [*([None] * undefaulted), *arguments.defaults]
    return [_Parameter(*pair) for pair in zip(arguments.args, defaults, strict=True)]


def _add_parsed_variable(
    workflow: WorkflowBuilder, parameter: _Parameter, names: FunctionNames
) -> None:
    value_type = _parse_variable_type(parameter.node, names)
    default = parameter.default
    value = Parameter.empty if default is None else parse_value(default, names)
    workflow.add_variable(parameter.node.arg, value_type, default=value)


def _parse_variable_type(parameter: ast.arg, names: FunctionNames) -> type:
    annotation = parameter.annotation
    if annotation is None:
        raise names.build_refusal(parameter, f"the variable {parameter.arg} has no type")
    imported = names.find_import(annotation)
    if imported is not None and isinstance(imported.value, type):
        return imported.value
    if isinstance(annotation, ast.Name) and annotation.id in _BUILT_IN_TYPES:
        return _BUILT_IN_TYPES[annotation.id]
    raise names.build_refusal(
        annotation,
        f"the type of the variable {parameter.arg} is neither a class that the module imports "
        "nor bool, int, float or str",
    )


def _list_steps(entry: ast.FunctionDef) -> list[ast.stmt]:
    """A workflow with no step holds ``pass`` alone."""
    is_empty = len(entry.body) == 1 and isinstance(entry.body[0], ast.Pass)
    return [] if is_empty else entry.body
