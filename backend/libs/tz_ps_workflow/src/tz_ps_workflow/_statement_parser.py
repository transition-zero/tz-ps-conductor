from __future__ import annotations

import ast
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from typing import Final, cast

from tz_ps_workflow._comparisons import Condition
from tz_ps_workflow._condition_parser import parse_condition
from tz_ps_workflow._function_names import FunctionNames
from tz_ps_workflow._import_parser import (
    FINISHED,
    FOR_EACH,
    LOOP_UNTIL,
    RUN_BRANCHES,
    ImportedName,
)
from tz_ps_workflow._loops import OnLimit
from tz_ps_workflow._names import (
    build_branch_name,
    build_output_name,
    build_pass_name,
    find_output_step_id,
)
from tz_ps_workflow._parsed import (
    ParsedBranches,
    ParsedCondition,
    ParsedForEach,
    ParsedLoop,
    ParsedStatement,
    ParsedStep,
    ParsedStopTest,
)
from tz_ps_workflow._references import Reference
from tz_ps_workflow._source import NESTED_TOO_DEEP, Source, is_nested_too_deep
from tz_ps_workflow._step_definition import find_step_definition
from tz_ps_workflow._value_parser import parse_value

_BODY_CALLS: Final = (LOOP_UNTIL, FOR_EACH, RUN_BRANCHES)


@dataclass
class PassNames:
    """The functions after the entry function, the ones that a loop has named, with the function
    that the loop calls, and the ones read. A loop names its pass function before the function
    comes in the module."""

    defined: frozenset[str]
    named: dict[str, ImportedName] = field(default_factory=dict)
    read: set[str] = field(default_factory=set)
    # The branch value names of each body function, which its parameters start with.
    branch_values: dict[str, tuple[str, ...]] = field(default_factory=dict)

    def add_named(self, node: ast.Name, names: FunctionNames, loop: ImportedName) -> None:
        if node.id not in self.defined or node.id in self.named:
            raise names.build_refusal(
                node, f"the module defines no function {node.id} that no other loop names"
            )
        self.named[node.id] = loop

    def add_read(self, function: ast.FunctionDef, source: Source) -> None:
        if function.name not in self.named or function.name in self.read:
            raise source.build_refusal(
                function, f"no loop before {function.name} names it as its pass function"
            )
        self.read.add(function.name)

    def get_loop(self, pass_name: str) -> ImportedName:
        return self.named[pass_name]

    def set_branch_values(self, body_name: str, names: tuple[str, ...]) -> None:
        self.branch_values[body_name] = names

    def list_branch_values(self, body_name: str) -> tuple[str, ...]:
        """A branches step names its body function before the function comes in the module, so
        the names of its branch values are known when the body is read."""
        return self.branch_values[body_name]


@dataclass(frozen=True)
class BlockContext:
    """``can_hold_stop_test`` holds at the top level of a pass function alone."""

    names: FunctionNames
    passes: PassNames
    can_hold_stop_test: bool = False

    def build_branch_context(self) -> BlockContext:
        return replace(self, can_hold_stop_test=False)


def parse_statement(statement: ast.stmt, context: BlockContext) -> ParsedStatement:
    """Each check of a statement runs in the order of the part it reads, so the first part
    outside the grammar is the one refused."""
    names = context.names
    if isinstance(statement, ast.If):
        return _parse_if(statement, context)
    if not isinstance(statement, ast.Expr | ast.Assign):
        quote = names.build_code_quote(statement)
        raise names.build_refusal(statement, f"{quote} is not a step, a condition or a stop test")
    target = _find_target(statement, names)
    call = _get_call(statement.value, names)
    _validate_output_name(target, call, names)
    return parse_call(call, context)


def parse_call(
    node: ast.Call, context: BlockContext
) -> ParsedStep | ParsedLoop | ParsedForEach | ParsedBranches:
    called = _get_called(node, context.names)
    if called == LOOP_UNTIL:
        return _parse_loop_call(node, context)
    if called == FOR_EACH:
        return _parse_for_each_call(node, context)
    if called == RUN_BRANCHES:
        return _parse_branches_call(node, context)
    function = cast(Callable[..., object], called.value)
    return _parse_step_call(node, function, context.names)


def find_returned_call(
    statement: ast.stmt, called: ImportedName, names: FunctionNames
) -> ast.Call | None:
    """The call in ``return <called>(...)``."""
    returned = statement.value if isinstance(statement, ast.Return) else None
    if isinstance(returned, ast.Call) and names.find_import(returned.func) == called:
        return returned
    return None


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


def _get_called(node: ast.Call, names: FunctionNames) -> ImportedName:
    called = names.find_import(node.func)
    if called is None or not (called in _BODY_CALLS or find_step_definition(called.value)):
        quote = names.build_code_quote(node.func)
        raise names.build_refusal(
            node,
            f"{quote} is not a step that the module imports, loop_until, for_each or run_branches",
        )
    return called


def _parse_step_call(
    node: ast.Call, function: Callable[..., object], names: FunctionNames
) -> ParsedStep:
    _validate_step_keywords(node, names)
    arguments = tuple(parse_value(argument, names) for argument in node.args)
    keywords = [_parse_keyword(keyword, names) for keyword in node.keywords]
    step_id = cast(str, dict(keywords)["id"])
    others = tuple((name, value) for name, value in keywords if name != "id")
    return ParsedStep(node, step_id, function, arguments, others)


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


def _parse_loop_call(node: ast.Call, context: BlockContext) -> ParsedLoop:
    """``start=`` and the variables that go to ``loop_until`` follow from the graph, so the
    comparison with the generated module reads them."""
    names = context.names
    _validate_step_keywords(node, names)
    loop_id = _parse_loop_id(node, names)
    pass_name = _parse_pass_name(node, loop_id, context, LOOP_UNTIL)
    max_passes, on_limit = _parse_loop_limit(node, names)
    return ParsedLoop(node, loop_id, pass_name, max_passes, on_limit)


def _parse_for_each_call(node: ast.Call, context: BlockContext) -> ParsedForEach:
    """The variables that go to ``for_each`` follow from the graph, so the comparison with the
    generated module reads them."""
    names = context.names
    _validate_step_keywords(node, names)
    loop_id = _parse_loop_id(node, names)
    pass_name = _parse_pass_name(node, loop_id, context, FOR_EACH)
    start = parse_value(_get_keyword_value(node, FOR_EACH, "start", names), names)
    items = parse_value(_get_keyword_value(node, FOR_EACH, "items", names), names)
    return ParsedForEach(node, loop_id, pass_name, start, items)


def _parse_branches_call(node: ast.Call, context: BlockContext) -> ParsedBranches:
    """The variables that go to ``run_branches`` follow from the graph, so the comparison with
    the generated module reads them."""
    names = context.names
    _validate_step_keywords(node, names)
    branches_id = _parse_loop_id(node, names)
    body_name = _parse_body_name(node, branches_id, context, RUN_BRANCHES, build_branch_name)
    over = parse_value(_get_keyword_value(node, RUN_BRANCHES, "over", names), names)
    _validate_over_shape(node, branches_id, over, names)
    context.passes.set_branch_values(body_name, tuple(cast("dict[str, object]", over)))
    start = parse_value(_get_keyword_value(node, RUN_BRANCHES, "start", names), names)
    limit = _get_keyword_value(node, RUN_BRANCHES, "max_parallel", names)
    return ParsedBranches(node, branches_id, body_name, over, start, parse_value(limit, names))


def _validate_over_shape(
    node: ast.Call, branches_id: str, over: object, names: FunctionNames
) -> None:
    """The names of ``over`` are the first parameters of the body function, so the parse reads
    them before it reads that function."""
    if not isinstance(over, dict) or not all(isinstance(name, str) for name in over):
        raise names.build_refusal(
            node, f"the over= of the branches step {branches_id!r} is a dict of names to tuples"
        )


def _get_keyword_value(
    node: ast.Call, loop: ImportedName, name: str, names: FunctionNames
) -> ast.expr:
    given = _find_keyword_value(node, name)
    if given is None:
        raise names.build_refusal(node, f"{loop.name} takes {name}=")
    return given


def _find_keyword_value(node: ast.Call, name: str) -> ast.expr | None:
    return next((keyword.value for keyword in node.keywords if keyword.arg == name), None)


def _parse_loop_id(node: ast.Call, names: FunctionNames) -> str:
    keyword = next(keyword for keyword in node.keywords if keyword.arg == "id")
    return cast(str, _parse_keyword(keyword, names)[1])


def _parse_pass_name(
    node: ast.Call, loop_id: str, context: BlockContext, loop: ImportedName
) -> str:
    return _parse_body_name(node, loop_id, context, loop, build_pass_name)


def _parse_body_name(
    node: ast.Call,
    step_id: str,
    context: BlockContext,
    call: ImportedName,
    build_name: Callable[[str], str],
) -> str:
    expected = build_name(step_id)
    named = node.args[0] if node.args else node
    if len(node.args) != 1 or not isinstance(named, ast.Name) or named.id != expected:
        raise context.names.build_refusal(
            named, f"the step {step_id!r} passes its body function {expected} alone"
        )
    context.passes.add_named(named, context.names, call)
    return expected


def _parse_loop_limit(node: ast.Call, names: FunctionNames) -> tuple[object, OnLimit]:
    max_passes = parse_value(_get_keyword_value(node, LOOP_UNTIL, "max_passes", names), names)
    on_limit = _find_keyword_value(node, "on_limit")
    limit = OnLimit.STOP if on_limit is None else parse_value(on_limit, names)
    return max_passes, cast(OnLimit, limit)


def _parse_if(statement: ast.If, context: BlockContext) -> ParsedStatement:
    if statement.orelse:
        return _parse_condition(statement, context)
    if context.can_hold_stop_test:
        return _parse_stop_test(statement, context.names)
    raise context.names.build_refusal(
        statement, "an if has an else, unless it is the stop test of a pass function"
    )


def _parse_stop_test(statement: ast.If, names: FunctionNames) -> ParsedStopTest:
    condition = _parse_test(statement, names)
    returned = statement.body[0]
    finished = find_returned_call(returned, FINISHED, names)
    if len(statement.body) > 1 or finished is None or len(finished.args) != 1 or finished.keywords:
        raise names.build_refusal(
            returned, "the stop test of a pass function holds return Finished(<value>) alone"
        )
    return ParsedStopTest(statement, condition, parse_value(finished.args[0], names))


def _parse_test(statement: ast.If, names: FunctionNames) -> Condition | Reference:
    if is_nested_too_deep(statement):
        raise names.build_refusal(statement, NESTED_TOO_DEEP)
    return parse_condition(statement.test, names)


def _parse_condition(statement: ast.If, context: BlockContext) -> ParsedCondition:
    """The branches end by giving the condition's output, which names the condition."""
    condition = _parse_test(statement, context.names)
    branch_context = context.build_branch_context()
    output, then = _parse_branch(statement.body, branch_context)
    condition_id = _get_condition_id(output, context.names)
    other_output, otherwise = _parse_branch(statement.orelse, branch_context)
    if other_output.id != output.id:
        raise context.names.build_refusal(
            other_output, f"each branch of this condition gives {output.id}"
        )
    return ParsedCondition(statement, condition_id, condition, then, otherwise)


def _get_condition_id(output: ast.Name, names: FunctionNames) -> str:
    condition_id = find_output_step_id(output.id)
    if condition_id is None:
        raise names.build_refusal(output, f"{output.id} is not the name of a step's output")
    return condition_id


def _parse_branch(
    statements: list[ast.stmt], context: BlockContext
) -> tuple[ast.Name, tuple[ParsedStatement, ...]]:
    """An empty branch, or one that ends with a condition, gives a name that the comparison
    with the generated module reads."""
    *leading, last = statements
    parsed = [parse_statement(statement, context) for statement in leading]
    target, given = _parse_branch_end(last, context.names)
    if isinstance(given, ast.Call):
        parsed.append(parse_call(given, context))
    elif leading and not isinstance(leading[-1], ast.If):
        raise context.names.build_refusal(
            given, "after a step, a branch gives the output of that step"
        )
    return target, tuple(parsed)


def _parse_branch_end(statement: ast.stmt, names: FunctionNames) -> tuple[ast.Name, ast.expr]:
    if not isinstance(statement, ast.Assign) or len(statement.targets) != 1:
        raise names.build_refusal(
            statement, "a branch ends by giving the output of its condition, as <id>_output = ..."
        )
    target = statement.targets[0]
    if not isinstance(target, ast.Name):
        raise names.build_refusal(target, "a branch gives the output of its condition by name")
    return target, statement.value
