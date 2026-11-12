from __future__ import annotations

import ast
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from inspect import Parameter
from typing import Final

from tz_ps_workflow._function_names import FunctionNames
from tz_ps_workflow._graph import LoopKind
from tz_ps_workflow._import_parser import FINISHED, NEXT_PASS, ImportedName
from tz_ps_workflow._module_parts import ModuleParts, build_read_names
from tz_ps_workflow._names import LOOP_INPUT_NAME, LOOP_ITEM_NAME
from tz_ps_workflow._parsed import ParsedBody, ParsedPass, ParsedVariable, ParsedWorkflow
from tz_ps_workflow._source import Positioned, Source
from tz_ps_workflow._statement_parser import (
    BlockContext,
    PassNames,
    find_returned_call,
    parse_statement,
)
from tz_ps_workflow._value_parser import parse_value
from tz_ps_workflow.errors import NotGeneratedCodeError

_BUILT_IN_TYPES: Final[Mapping[str, type]] = {"bool": bool, "int": int, "float": float, "str": str}

# The parameters that each kind of pass function takes before the variables that it reads.
_PASS_PARAMETERS: Final[Mapping[LoopKind, tuple[str, ...]]] = {
    LoopKind.LOOP_UNTIL: (LOOP_INPUT_NAME,),
    LoopKind.FOR_EACH: (LOOP_INPUT_NAME, LOOP_ITEM_NAME),
}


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
        passes = PassNames(frozenset(function.name for function in parts.functions[1:]))
        self._parse_entry(self.parsed.workflow, passes)
        for statement in others:
            self._parse_pass(_get_function(self.source, statement), passes)

    def _parse_entry(self, workflow: ParsedWorkflow, passes: PassNames) -> None:
        function = workflow.node
        _validate_no_decorator(self.source, function)
        parameters = _list_parameters(self.source, function)
        _validate_no_loop_input(self.source, function, parameters)
        _validate_no_type_parameter(self.source, function)
        names = self._build_names(function, [parameter.node.arg for parameter in parameters])
        for parameter in parameters:
            workflow.variables.append(_parse_variable(parameter, names))
        _validate_returns_none(self.source, function)
        for statement in _list_steps(function):
            workflow.statements.append(parse_statement(statement, BlockContext(names, passes)))

    def _parse_pass(self, function: ast.FunctionDef, passes: PassNames) -> None:
        """A pass function of ``loop_until`` ends with ``return NextPass(...)``, and its stop
        test is an ``if`` with no ``else`` at its top level. One of ``for_each`` ends with the
        name of its last step's output."""
        passes.add_read(function, self.source)
        kind = passes.get_kind(function.name)
        names = self._parse_pass_head(function, kind)
        is_loop_until = kind is LoopKind.LOOP_UNTIL
        context = BlockContext(names, passes, can_hold_stop_test=is_loop_until)
        *statements, last = function.body
        parsed = tuple(parse_statement(statement, context) for statement in statements)
        self._validate_pass_end(last, kind, names)
        self.parsed.passes[function.name] = ParsedPass(function, parsed)

    def _validate_pass_end(self, last: ast.stmt, kind: LoopKind, names: FunctionNames) -> None:
        if kind is LoopKind.LOOP_UNTIL:
            if find_returned_call(last, NEXT_PASS, names) is None:
                raise self.source.build_refusal(
                    last, "a pass function ends with return NextPass(...)"
                )
            return
        given = last.value if isinstance(last, ast.Return) else None
        if not isinstance(given, ast.Name):
            raise self.source.build_refusal(
                last, "a pass function of for_each ends with return, and the name of one output"
            )

    def _parse_pass_head(self, function: ast.FunctionDef, kind: LoopKind) -> FunctionNames:
        _validate_no_decorator(self.source, function)
        variables = _list_pass_variables(self.source, function, kind)
        _validate_no_type_parameter(self.source, function)
        names = replace(self._build_names(function, variables), pass_kind=kind)
        if kind is LoopKind.LOOP_UNTIL:
            _validate_pass_returns(function, names)
        return names

    def _build_names(self, function: ast.FunctionDef, variables: list[str]) -> FunctionNames:
        read_names = build_read_names([function])
        return FunctionNames(self.source, self.imports, frozenset(variables), read_names)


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


def _validate_no_loop_input(
    source: Source, function: ast.FunctionDef, parameters: list[_Parameter]
) -> None:
    """A pass function in the place of the workflow function is refused before the builder
    reads ``loop_input`` as a variable."""
    if parameters and parameters[0].node.arg == LOOP_INPUT_NAME:
        raise source.build_refusal(
            function,
            f"the first function of a generated module is its workflow function, which takes no "
            f"{LOOP_INPUT_NAME}",
        )


def _validate_pass_returns(function: ast.FunctionDef, names: FunctionNames) -> None:
    """The types inside the brackets follow from the graph, so the comparison with the
    generated module reads them."""
    returns = function.returns
    is_pass_type = (
        isinstance(returns, ast.BinOp)
        and isinstance(returns.op, ast.BitOr)
        and _is_subscript_of(returns.left, FINISHED, names)
        and _is_subscript_of(returns.right, NEXT_PASS, names)
    )
    if not is_pass_type:
        raise names.build_refusal(
            returns or function, "a pass function returns Finished[...] | NextPass[...]"
        )


def _is_subscript_of(node: ast.expr, called: ImportedName, names: FunctionNames) -> bool:
    return isinstance(node, ast.Subscript) and names.find_import(node.value) == called


def _list_pass_variables(source: Source, function: ast.FunctionDef, kind: LoopKind) -> list[str]:
    expected = _PASS_PARAMETERS[kind]
    parameters = function.args.args
    if tuple(parameter.arg for parameter in parameters[: len(expected)]) != expected:
        place: Positioned = parameters[0] if parameters else function
        raise source.build_refusal(
            place, f"a pass function of {kind.value} takes {' and then '.join(expected)} first"
        )
    return [parameter.arg for parameter in parameters[len(expected) :]]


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
