from __future__ import annotations

from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from typing import cast

from tz_ps_workflow._blocks import Branch, LoopBody, StepBlock
from tz_ps_workflow._graph import WorkflowGraph
from tz_ps_workflow._names import parse_python_name
from tz_ps_workflow._parsed import (
    ParsedBody,
    ParsedCondition,
    ParsedLoop,
    ParsedStatement,
    ParsedStep,
    ParsedVariable,
    ParsedWorkflow,
)
from tz_ps_workflow._references import Reference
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
    with raise_builder_errors_as_refusals(source, variable.node):
        built.add_variable(variable.node.arg, variable.value_type, default=variable.default)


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
    else:
        # The parse reads a stop test at the top level of a pass function alone.
        cast(LoopBody, block).set_finished_when(statement.condition, value=statement.value)


def _add_built_condition(build: _Build, condition: ParsedCondition, block: StepBlock) -> None:
    then, otherwise = Branch(), Branch()
    _add_built_statements(build, condition.then, then)
    _add_built_statements(build, condition.otherwise, otherwise)
    block.add_condition(condition.condition_id, condition.condition, then=then, otherwise=otherwise)


def _add_built_loop(build: _Build, loop: ParsedLoop, block: StepBlock) -> None:
    body = LoopBody()
    _add_built_statements(build, build.parsed.get_pass(loop.pass_name).statements, body)
    max_passes = cast("int | Reference", loop.max_passes)
    block.add_loop_until(loop.loop_id, body=body, max_passes=max_passes, on_limit=loop.on_limit)
