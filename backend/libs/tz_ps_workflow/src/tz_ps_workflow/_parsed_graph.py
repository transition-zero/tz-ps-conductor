from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager

from tz_ps_workflow._blocks import StepBlock
from tz_ps_workflow._graph import WorkflowGraph
from tz_ps_workflow._names import parse_python_name
from tz_ps_workflow._parsed import ParsedBody, ParsedStatement, ParsedVariable, ParsedWorkflow
from tz_ps_workflow._source import Positioned, Source
from tz_ps_workflow._workflow_builder import WorkflowBuilder
from tz_ps_workflow.errors import WorkflowError


class _BuiltWorkflow(WorkflowBuilder):
    @property
    def graph(self) -> WorkflowGraph:
        return self._graph


def build_graph(source: Source, parsed: ParsedBody) -> WorkflowGraph:
    """Builds what the parse read with the builder's own calls. The builder reads only parts
    before the one where the parse stopped, so a refusal of the builder comes first."""
    workflow = parsed.workflow
    graph = None if workflow is None else _build_workflow(source, workflow)
    if graph is None or parsed.refusal is not None:
        raise parsed.get_refusal()
    return graph


def add_built_statement(source: Source, statement: ParsedStatement, block: StepBlock) -> None:
    with raise_builder_errors_as_refusals(source, statement.node):
        keywords = dict(statement.keywords)
        block.add_step(statement.step_id, statement.function, *statement.arguments, **keywords)


@contextmanager
def raise_builder_errors_as_refusals(source: Source, node: Positioned) -> Iterator[None]:
    """A builder error becomes a refusal at the part that the builder call read (decision 31
    of the design), with the error as its cause."""
    try:
        yield
    except WorkflowError as error:
        raise source.build_refusal(node, str(error)) from error


def _build_workflow(source: Source, workflow: ParsedWorkflow) -> WorkflowGraph:
    with raise_builder_errors_as_refusals(source, workflow.node):
        built = _BuiltWorkflow(parse_python_name(workflow.node.name))
    for variable in workflow.variables:
        _add_built_variable(source, variable, built)
    for statement in workflow.statements:
        add_built_statement(source, statement, built)
    return built.graph


def _add_built_variable(source: Source, variable: ParsedVariable, built: WorkflowBuilder) -> None:
    with raise_builder_errors_as_refusals(source, variable.node):
        built.add_variable(variable.node.arg, variable.value_type, default=variable.default)
