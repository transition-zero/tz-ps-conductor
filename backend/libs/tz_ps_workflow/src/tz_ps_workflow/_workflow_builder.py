from __future__ import annotations

from dataclasses import replace
from inspect import Parameter
from typing import ClassVar, Self

from tz_ps_models import NetworkRef

from tz_ps_workflow._blocks import StepBlock, validate_new_ids
from tz_ps_workflow._frameworks import validate_framework
from tz_ps_workflow._functions import FunctionBody, build_function_graph, validate_functions
from tz_ps_workflow._graph import Step, Variable, WorkflowGraph
from tz_ps_workflow._module_names import validate_module_names
from tz_ps_workflow._names import validate_workflow_name
from tz_ps_workflow._references import Reference
from tz_ps_workflow._validation import build_received_frameworks, validate_graph
from tz_ps_workflow._variables import build_variable
from tz_ps_workflow.errors import StepNotFoundError


class WorkflowBuilder(StepBlock):
    """The variables and the top block of one workflow. Each call checks the whole graph."""

    _first_input: ClassVar[Reference | None] = None

    def __init__(self, name: str) -> None:
        self._graph = WorkflowGraph(validate_workflow_name(name))

    @property
    def variables(self) -> tuple[Variable, ...]:
        return self._graph.variables

    def add_variable(
        self, name: str, value_type: type, *, default: object = Parameter.empty
    ) -> Self:
        return self._add_variable_to_graph(Variable(name, value_type, default))

    def add_network_variable(
        self, name: str, *, framework: str, default: object = Parameter.empty
    ) -> Self:
        """``framework`` must be one that this process registers. A run refuses a network of
        another framework, and keeps a version that ``default`` names."""
        framework = validate_framework(name, framework)
        return self._add_variable_to_graph(Variable(name, NetworkRef, default, framework))

    def add_function(self, name: str, body: FunctionBody, /) -> Self:
        """A function calls only a function added before it. A step id is unique across the
        workflow and every function."""
        self._set_graph(build_function_graph(self._graph, body.build_definition(name)))
        return self

    def list_network_frameworks(self, step_id: str) -> list[tuple[str, str]]:
        """Each argument of the step call that holds a network of a declared framework, as
        the name of its parameter and the framework, in the order of the signature."""
        frameworks = build_received_frameworks(self._graph)
        if step_id not in frameworks:
            raise StepNotFoundError(
                f"the workflow {self._graph.name!r} calls no step with the id {step_id!r}"
            )
        return list(frameworks[step_id])

    @classmethod
    def _build_around(cls, graph: WorkflowGraph) -> Self:
        """``graph`` is one that a builder has checked."""
        built = cls(graph.name)
        built._graph = graph
        return built

    def _add_variable_to_graph(self, variable: Variable) -> Self:
        built = build_variable(self._graph, variable)
        self._set_graph(replace(self._graph, variables=(*self._graph.variables, built)))
        return self

    def _list_steps(self) -> tuple[Step, ...]:
        return self._graph.steps

    def _add_built_step(self, step: Step) -> None:
        validate_new_ids(f"the workflow {self._graph.name!r}", self._graph.steps, step)
        self._set_graph(replace(self._graph, steps=(*self._graph.steps, step)))

    def _set_graph(self, graph: WorkflowGraph) -> None:
        validate_functions(graph)
        validate_graph(graph)
        validate_module_names(graph, self._graph)
        self._graph = graph
