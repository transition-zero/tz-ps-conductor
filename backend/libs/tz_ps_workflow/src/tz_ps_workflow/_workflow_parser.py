from __future__ import annotations

import ast
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from inspect import Parameter
from typing import Annotated, Final, TypeIs

from tz_ps_models import NetworkRef

from tz_ps_workflow._frameworks import OfFramework
from tz_ps_workflow._function_names import FunctionNames
from tz_ps_workflow._import_parser import (
    FINISHED,
    FOR_EACH,
    NEXT_PASS,
    RUN_BRANCHES,
    ImportedName,
)
from tz_ps_workflow._module_parts import ModuleParts, build_read_names
from tz_ps_workflow._names import (
    BRANCH_START_NAME,
    CURRENT_PASS_NAME,
    LOOP_INPUT_NAME,
    LOOP_ITEM_NAME,
)
from tz_ps_workflow._parsed import (
    ParsedBody,
    ParsedBranchBody,
    ParsedPass,
    ParsedStatement,
    ParsedVariable,
    ParsedWorkflow,
)
from tz_ps_workflow._pass_read_parser import find_previous_read, parse_previous_call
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
# NetworkRef, then OfFramework(...).
_ANNOTATED_PART_COUNT: Final = 2
_NETWORK_VARIABLE_TYPE: Final = 'Annotated[NetworkRef, OfFramework("<framework>")]'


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
        passes.add_read(function, self.source)
        called = passes.get_loop(function.name)
        if called == RUN_BRANCHES:
            self._parse_branch_body(function, passes)
        elif called == FOR_EACH:
            self._parse_for_each_pass(function, passes)
        else:
            self._parse_loop_until_pass(function, passes)

    def _parse_branch_body(self, function: ast.FunctionDef, passes: PassNames) -> None:
        """The return type of the body follows from the graph, so the comparison with the
        generated module reads it."""
        names = self._parse_branch_head(function, passes.list_branch_values(function.name))
        *statements, last = function.body
        parsed = tuple(
            parse_statement(statement, BlockContext(names, passes)) for statement in statements
        )
        if not (isinstance(last, ast.Return) and isinstance(last.value, ast.Name)):
            raise self.source.build_refusal(
                last,
                "the body function of run_branches ends with return <the output of its last step>",
            )
        self.parsed.branch_bodies[function.name] = ParsedBranchBody(function, parsed)

    def _parse_branch_head(
        self, function: ast.FunctionDef, value_names: tuple[str, ...]
    ) -> FunctionNames:
        """After ``branch_start`` come the branch values, in the order of the ``over`` that the
        ``run_branches`` call read, and then the variables that the body reads."""
        _validate_no_decorator(self.source, function)
        _validate_no_type_parameter(self.source, function)
        parameters = _list_branch_parameters(self.source, function)
        _validate_branch_values(self.source, function, parameters, value_names)
        names = self._build_names(function, parameters[len(value_names) :])
        return replace(names, is_branch=True, branch_values=frozenset(value_names))

    def _parse_for_each_pass(self, function: ast.FunctionDef, passes: PassNames) -> None:
        """The return type of the pass function follows from the graph, so the comparison with
        the generated module reads it."""
        names = self._parse_for_each_head(function)
        *statements, last = function.body
        parsed = tuple(
            parse_statement(statement, BlockContext(names, passes)) for statement in statements
        )
        if not (isinstance(last, ast.Return) and isinstance(last.value, ast.Name)):
            raise self.source.build_refusal(
                last, "a pass function of for_each ends with return <the output of its last step>"
            )
        self.parsed.passes[function.name] = ParsedPass(function, parsed)

    def _parse_for_each_head(self, function: ast.FunctionDef) -> FunctionNames:
        _validate_no_decorator(self.source, function)
        parameters = _list_pass_variables(self.source, function)
        if parameters[:1] != [LOOP_ITEM_NAME]:
            raise self.source.build_refusal(
                function.args.args[1] if parameters else function,
                f"a pass function of for_each takes {LOOP_ITEM_NAME} after {LOOP_INPUT_NAME}",
            )
        _validate_no_type_parameter(self.source, function)
        names = self._build_names(function, parameters[1:])
        return replace(names, is_pass=True, has_loop_item=True)

    def _parse_loop_until_pass(self, function: ast.FunctionDef, passes: PassNames) -> None:
        """A pass function ends with ``return NextPass(...)``, and its stop test is an ``if``
        with no ``else`` at its top level."""
        names = self._parse_pass_head(function, passes)
        *statements, last = function.body
        names, parsed = self._parse_pass_body(statements, names, passes)
        if find_returned_call(last, NEXT_PASS, names) is None:
            raise self.source.build_refusal(last, "a pass function ends with return NextPass(...)")
        self.parsed.passes[function.name] = ParsedPass(function, parsed)

    def _parse_pass_body(
        self, statements: list[ast.stmt], names: FunctionNames, passes: PassNames
    ) -> tuple[FunctionNames, tuple[ParsedStatement, ...]]:
        """In source order, so a refusal names the first statement outside the grammar, and a
        read of the pass before binds only for the statements after it."""
        parsed = []
        for statement in statements:
            found = find_previous_read(statement, names)
            if found is None:
                context = BlockContext(names, passes, can_hold_stop_test=True)
                parsed.append(parse_statement(statement, context))
                continue
            target, call = found
            reads = {**names.previous_reads, target.id: parse_previous_call(call, names)}
            names = replace(names, previous_reads=reads)
        return names, tuple(parsed)

    def _parse_pass_head(self, function: ast.FunctionDef, passes: PassNames) -> FunctionNames:
        _validate_no_decorator(self.source, function)
        has_current_pass = _has_current_pass(function)
        variables = _list_pass_variables(self.source, function)[int(has_current_pass) :]
        _validate_no_type_parameter(self.source, function)
        names = self._build_names(function, variables)
        names = replace(names, is_pass=True, has_current_pass=has_current_pass)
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


def _validate_branch_values(
    source: Source, function: ast.FunctionDef, parameters: list[str], value_names: tuple[str, ...]
) -> None:
    if tuple(parameters[: len(value_names)]) != value_names:
        named = ", ".join(value_names)
        raise source.build_refusal(
            function,
            f"the body function of run_branches takes {BRANCH_START_NAME} and then each branch "
            f"value in the order of its over=, which names {named}",
        )


def _list_branch_parameters(source: Source, function: ast.FunctionDef) -> list[str]:
    parameters = function.args.args
    if not parameters or parameters[0].arg != BRANCH_START_NAME:
        place: Positioned = parameters[0] if parameters else function
        raise source.build_refusal(
            place, f"the body function of run_branches takes {BRANCH_START_NAME} first"
        )
    return [parameter.arg for parameter in parameters[1:]]


def _list_pass_variables(source: Source, function: ast.FunctionDef) -> list[str]:
    parameters = function.args.args
    if not parameters or parameters[0].arg != LOOP_INPUT_NAME:
        place: Positioned = parameters[0] if parameters else function
        raise source.build_refusal(place, f"a pass function takes {LOOP_INPUT_NAME} first")
    return [parameter.arg for parameter in parameters[1:]]


def _has_current_pass(function: ast.FunctionDef) -> bool:
    """The parameter after the loop input; its type follows from the graph, so the comparison
    with the generated module reads it."""
    parameters = function.args.args
    return len(parameters) > 1 and parameters[1].arg == CURRENT_PASS_NAME


def _parse_variable(parameter: _Parameter, names: FunctionNames) -> ParsedVariable:
    node = parameter.node
    if node.annotation is None:
        raise names.build_refusal(node, f"the variable {node.arg} has no type")
    framework = _find_network_framework(node.arg, node.annotation, names)
    value_type = NetworkRef if framework is not None else _parse_variable_type(node, names)
    default = parameter.default
    value = Parameter.empty if default is None else parse_value(default, names)
    return ParsedVariable(node, value_type, value, framework)


def _parse_variable_type(parameter: ast.arg, names: FunctionNames) -> type:
    annotation = parameter.annotation
    imported = None if annotation is None else names.find_import(annotation)
    if imported is not None and isinstance(imported.value, type):
        return imported.value
    if isinstance(annotation, ast.Name) and annotation.id in _BUILT_IN_TYPES:
        return _BUILT_IN_TYPES[annotation.id]
    raise names.build_refusal(
        annotation or parameter,
        f"the type of the variable {parameter.arg} is neither a class that the module imports "
        "nor bool, int, float or str",
    )


def _find_network_framework(name: str, annotation: ast.expr, names: FunctionNames) -> str | None:
    """The framework of ``Annotated[NetworkRef, OfFramework("<framework>")]``, or None for a
    type that is not ``Annotated``."""
    if not _is_annotated(annotation, names):
        return None
    framework = _find_framework_text(annotation.slice, names)
    if framework is None:
        message = f"the type of the network variable {name} is {_NETWORK_VARIABLE_TYPE}"
        raise names.build_refusal(annotation, message)
    return framework


def _is_annotated(annotation: ast.expr, names: FunctionNames) -> TypeIs[ast.Subscript]:
    return isinstance(annotation, ast.Subscript) and _is_import_of(
        annotation.value, Annotated, names
    )


def _find_framework_text(parts: ast.expr, names: FunctionNames) -> str | None:
    if not (isinstance(parts, ast.Tuple) and len(parts.elts) == _ANNOTATED_PART_COUNT):
        return None
    value_type, marker = parts.elts
    if not (_is_import_of(value_type, NetworkRef, names) and isinstance(marker, ast.Call)):
        return None
    if not _is_import_of(marker.func, OfFramework, names) or marker.keywords:
        return None
    text = marker.args[0] if len(marker.args) == 1 else None
    return text.value if isinstance(text, ast.Constant) and isinstance(text.value, str) else None


def _is_import_of(node: ast.expr, value: object, names: FunctionNames) -> bool:
    imported = names.find_import(node)
    return imported is not None and imported.value is value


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
