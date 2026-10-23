from __future__ import annotations

from dataclasses import replace
from inspect import Parameter
from typing import ClassVar, Self

from tz_ps_workflow._blocks import StepBlock, validate_new_ids
from tz_ps_workflow._graph import Step, Variable, WorkflowGraph
from tz_ps_workflow._module_names import validate_module_names
from tz_ps_workflow._names import validate_workflow_name
from tz_ps_workflow._references import Reference
from tz_ps_workflow._validation import validate_graph
from tz_ps_workflow._variables import build_variable


class WorkflowBuilder(StepBlock):
    """The variables and the top block of one workflow. Each call checks the whole graph."""

    _first_input: ClassVar[Reference | None] = None

    def __init__(self, name: str) -> None:
        self._graph = WorkflowGraph(validate_workflow_name(name))

    def add_variable(
        self, name: str, value_type: type, *, default: object = Parameter.empty
    ) -> Self:
        variable = build_variable(self._graph, Variable(name, value_type, default))
        self._set_graph(replace(self._graph, variables=(*self._graph.variables, variable)))
        return self

    @classmethod
    def _build_around(cls, graph: WorkflowGraph) -> Self:
        """``graph`` is one that a builder has checked."""
        built = cls(graph.name)
        built._graph = graph
        return built

    def _list_steps(self) -> tuple[Step, ...]:
        return self._graph.steps

    def _add_built_step(self, step: Step) -> None:
        validate_new_ids(f"the workflow {self._graph.name!r}", self._graph.steps, step)
        self._set_graph(replace(self._graph, steps=(*self._graph.steps, step)))

    def _set_graph(self, graph: WorkflowGraph) -> None:
        validate_graph(graph)
        validate_module_names(graph)
        self._graph = graph
