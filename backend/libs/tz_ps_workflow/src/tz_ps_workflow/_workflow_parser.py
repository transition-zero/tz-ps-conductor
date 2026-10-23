from __future__ import annotations

import ast
from collections.abc import Mapping
from dataclasses import dataclass, field
from inspect import Parameter
from typing import Final

from tz_ps_workflow._function_names import FunctionNames
from tz_ps_workflow._import_parser import ImportedName
from tz_ps_workflow._module_parts import ModuleParts, build_read_names
from tz_ps_workflow._parsed import ParsedBody, ParsedVariable, ParsedWorkflow
from tz_ps_workflow._source import Source
from tz_ps_workflow._statement_parser import parse_statement
from tz_ps_workflow._value_parser import parse_value
from tz_ps_workflow.errors import NotGeneratedCodeError

_BUILT_IN_TYPES: Final[Mapping[str, type]] = {"bool": bool, "int": int, "float": float, "str": str}


@dataclass(frozen=True)
class _Parameter:
    node: ast.arg
    default: ast.expr | None


def parse_workflow(
    source: Source, imports: Mapping[str, ImportedName], parts: ModuleParts
) -> ParsedBody:
    """Reads the module after its imports in source order, and stops at the first part outside
    the grammar, so the answer holds every part before it."""
    parse = _BodyParse(source, imports)
    try:
        parse.parse_body(parts)
    except NotGeneratedCodeError as refusal:
        parse.parsed.refusal = refusal
    return parse.parsed


@dataclass
class _BodyParse:
    source: Source
    imports: Mapping[str, ImportedName]
    parsed: ParsedBody = field(default_factory=ParsedBody)

    def parse_body(self, parts: ModuleParts) -> None:
        if not parts.body:
            # An import that no function reads is refused before this.
            raise NotGeneratedCodeError(1, 1, "the module defines no workflow function")
        entry, *others = parts.body
        self.parsed.workflow = ParsedWorkflow(_get_function(self.source, entry))
        self._parse_entry(self.parsed.workflow)
        if others:
            function = _get_function(self.source, others[0])
            raise self.source.build_refusal(
                function, "a generated module of steps holds one function"
            )

    def _parse_entry(self, workflow: ParsedWorkflow) -> None:
        function = workflow.node
        _validate_no_decorator(self.source, function)
        parameters = _list_parameters(self.source, function)
        _validate_no_type_parameter(self.source, function)
        names = self._build_names(function, parameters)
        for parameter in parameters:
            workflow.variables.append(_parse_variable(parameter, names))
        _validate_returns_none(self.source, function)
        for statement in _list_steps(function):
            workflow.statements.append(parse_statement(statement, names))

    def _build_names(
        self, function: ast.FunctionDef, parameters: list[_Parameter]
    ) -> FunctionNames:
        variables = frozenset(parameter.node.arg for parameter in parameters)
        return FunctionNames(self.source, self.imports, variables, build_read_names([function]))


def _get_function(source: Source, statement: ast.stmt) -> ast.FunctionDef:
    if not isinstance(statement, ast.FunctionDef):
        raise source.build_refusal(
            statement,
            f"{source.build_code_quote(statement)} is not part of a generated module, which "
            "holds from-imports and then functions alone",
        )
    return statement


def _validate_no_decorator(source: Source, function: ast.FunctionDef) -> None:
    if function.decorator_list:
        raise source.build_refusal(
            function.decorator_list[0], "a function of a generated module has no decorator"
        )


def _validate_no_type_parameter(source: Source, function: ast.FunctionDef) -> None:
    if function.type_params:
        raise source.build_refusal(
            function.type_params[0], "a function of a generated module has no type parameter"
        )


def _list_parameters(source: Source, function: ast.FunctionDef) -> list[_Parameter]:
    arguments = function.args
    if arguments.posonlyargs or arguments.vararg or arguments.kwonlyargs or arguments.kwarg:
        raise source.build_refusal(
            function,
            "each variable of a generated module is a plain parameter of its entry function",
        )
    undefaulted = len(arguments.args) - len(arguments.defaults)
    defaults: list[ast.expr | None] = [*([None] * undefaulted), *arguments.defaults]
    return [_Parameter(*pair) for pair in zip(arguments.args, defaults, strict=True)]


def _parse_variable(parameter: _Parameter, names: FunctionNames) -> ParsedVariable:
    value_type = _parse_variable_type(parameter.node, names)
    default = parameter.default
    value = Parameter.empty if default is None else parse_value(default, names)
    return ParsedVariable(parameter.node, value_type, value)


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


def _validate_returns_none(source: Source, function: ast.FunctionDef) -> None:
    returns = function.returns
    if not (isinstance(returns, ast.Constant) and returns.value is None):
        raise source.build_refusal(
            returns or function, "the workflow function of a generated module returns None"
        )


def _list_steps(entry: ast.FunctionDef) -> list[ast.stmt]:
    """A workflow with no step holds ``pass`` alone."""
    is_empty = len(entry.body) == 1 and isinstance(entry.body[0], ast.Pass)
    return [] if is_empty else entry.body
