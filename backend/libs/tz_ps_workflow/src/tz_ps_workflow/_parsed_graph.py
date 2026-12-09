from __future__ import annotations

from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from typing import cast

from tz_ps_workflow._blocks import Branch, BranchBody, LoopBody, StepBlock
from tz_ps_workflow._comparisons import Equal
from tz_ps_workflow._graph import WorkflowGraph
from tz_ps_workflow._names import parse_python_name
from tz_ps_workflow._parsed import (
    ParsedBody,
    ParsedBranches,
    ParsedCondition,
    ParsedForEach,
    ParsedLoop,
    ParsedStatement,
    ParsedStep,
    ParsedVariable,
    ParsedWorkflow,
)
from tz_ps_workflow._references import BranchStart, LoopInput, Reference
from tz_ps_workflow._source import NESTED_TOO_DEEP, Positioned, Source
from tz_ps_workflow._workflow_builder import WorkflowBuilder
from tz_ps_workflow.errors import NotGeneratedCodeError, WorkflowError


class _BuiltWorkflow(WorkflowBuilder):
    @property
    def graph(self) -> WorkflowGraph:
        return self._graph


@dataclass(frozen=True)
class _Build:
    source: Source
    parsed: ParsedBody


def build_graph(source: Source, parsed: ParsedBody) -> WorkflowGraph:
    """Builds what the parse read with the builder's own calls. The builder reads only parts
    before the one where the parse stopped, so a refusal of the builder comes first."""
    workflow = parsed.workflow
    graph = None if workflow is None else _build_workflow(_Build(source, parsed), workflow)
    if graph is None or parsed.refusal is not None:
        raise parsed.get_refusal()
    return graph


@contextmanager
def raise_builder_errors_as_refusals(source: Source, node: Positioned) -> Iterator[None]:
    """A builder error becomes a refusal at the part that the builder call read, with the error
    as its cause (decision 31 of the design)."""
    try:
        yield
    except NotGeneratedCodeError:
        raise
    except WorkflowError as error:
        raise source.build_refusal(node, str(error)) from error
    except RecursionError as error:
        raise source.build_refusal(node, NESTED_TOO_DEEP) from error


def _build_workflow(build: _Build, workflow: ParsedWorkflow) -> WorkflowGraph:
    with raise_builder_errors_as_refusals(build.source, workflow.node):
        built = _BuiltWorkflow(parse_python_name(workflow.node.name))
    for variable in workflow.variables:
        _add_built_variable(build.source, variable, built)
    _add_built_statements(build, workflow.statements, built)
    return built.graph


def _add_built_variable(source: Source, variable: ParsedVariable, built: WorkflowBuilder) -> None:
    name, default = variable.node.arg, variable.default
    with raise_builder_errors_as_refusals(source, variable.node):
        if variable.framework is None:
            built.add_variable(name, variable.value_type, default=default)
        else:
            built.add_network_variable(name, framework=variable.framework, default=default)


def _add_built_statements(
    build: _Build, statements: Sequence[ParsedStatement], block: StepBlock
) -> None:
    for statement in statements:
        with raise_builder_errors_as_refusals(build.source, statement.node):
            _add_built_statement(build, statement, block)


def _add_built_statement(build: _Build, statement: ParsedStatement, block: StepBlock) -> None:
    if isinstance(statement, ParsedStep):
        keywords = dict(statement.keywords)
        block.add_step(statement.step_id, statement.function, *statement.arguments, **keywords)
    elif isinstance(statement, ParsedCondition):
        _add_built_condition(build, statement, block)
    elif isinstance(statement, ParsedLoop):
        _add_built_loop(build, statement, block)
    elif isinstance(statement, ParsedForEach):
        _add_built_for_each(build, statement, block)
    elif isinstance(statement, ParsedBranches):
        _add_built_branches(build, statement, block)
    else:
        # The parse reads a stop test at the top level of a pass function alone.
        cast(LoopBody, block).set_finished_when(statement.condition, value=statement.value)


def _add_built_condition(build: _Build, condition: ParsedCondition, block: StepBlock) -> None:
    then, otherwise = Branch(), Branch()
    _add_built_statements(build, condition.then, then)
    _add_built_statements(build, condition.otherwise, otherwise)
    block.add_condition(condition.condition_id, condition.condition, then=then, otherwise=otherwise)


def _add_built_loop(build: _Build, loop: ParsedLoop, block: StepBlock) -> None:
    body = _build_loop_body(build, loop.pass_name)
    max_passes = cast("int | Reference", loop.max_passes)
    block.add_loop_until(loop.loop_id, body=body, max_passes=max_passes, on_limit=loop.on_limit)


def _add_built_for_each(build: _Build, loop: ParsedForEach, block: StepBlock) -> None:
    body = _build_for_each_body(build, loop.pass_name)
    start, items = cast(Reference, loop.start), cast(Reference, loop.items)
    block.add_for_each(loop.loop_id, start=start, items=items, body=body)


def _add_built_branches(build: _Build, branches: ParsedBranches, block: StepBlock) -> None:
    body = _build_branch_body(build, branches.body_name)
    over = cast("Mapping[str, tuple[object, ...]]", branches.over)
    start, limit = cast(Reference, branches.start), cast("int | Reference", branches.max_parallel)
    block.add_branches(branches.branches_id, over=over, body=body, max_parallel=limit, start=start)


def _build_branch_body(build: _Build, body_name: str) -> BranchBody:
    parsed = build.parsed.find_branch_body(body_name)
    if parsed is None:
        # A condition that gives the branch start stands in for an unread body, as it does for a
        # loop, so a later step that reads the branches step's output still builds.
        return BranchBody().add_condition(
            parse_python_name(body_name),
            Equal(BranchStart(), BranchStart()),
            then=Branch(),
            otherwise=Branch(),
        )
    body = BranchBody()
    _add_built_statements(build, parsed.statements, body)
    return body


def _build_for_each_body(build: _Build, pass_name: str) -> LoopBody:
    parsed_pass = build.parsed.find_pass(pass_name)
    if parsed_pass is None:
        # A condition that gives the pass input stands in for an unread body, as a stop test does.
        return LoopBody().add_condition(
            parse_python_name(pass_name),
            Equal(LoopInput(), LoopInput()),
            then=Branch(),
            otherwise=Branch(),
        )
    body = LoopBody()
    _add_built_statements(build, parsed_pass.statements, body)
    return body


def _build_loop_body(build: _Build, pass_name: str) -> LoopBody:
    body = LoopBody()
    parsed_pass = build.parsed.find_pass(pass_name)
    if parsed_pass is None:
        # A stop test stands in for an unread body, so a later step that reads the loop's output
        # builds, and a builder refusal there comes before the refusal of the parse.
        return body.set_finished_when(Equal(LoopInput(), LoopInput()), value=LoopInput())
    _add_built_statements(build, parsed_pass.statements, body)
    return body
