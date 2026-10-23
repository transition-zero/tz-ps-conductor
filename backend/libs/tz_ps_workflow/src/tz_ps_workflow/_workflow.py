from __future__ import annotations

import os
from collections.abc import Callable
from dataclasses import replace
from inspect import Parameter
from pathlib import Path

from tz_ps_workflow._arguments import StepArguments, build_step_call
from tz_ps_workflow._generator import build_module_text
from tz_ps_workflow._graph import Variable, WorkflowGraph
from tz_ps_workflow._module_names import validate_module_names
from tz_ps_workflow._names import validate_workflow_name
from tz_ps_workflow._variables import build_variable


class Workflow:
    """Each call changes this workflow in place and answers it, so the calls chain."""

    def __init__(self, name: str) -> None:
        self._graph = WorkflowGraph(validate_workflow_name(name))

    def add_variable(
        self, name: str, value_type: type, *, default: object = Parameter.empty
    ) -> Workflow:
        variable = build_variable(self._graph, Variable(name, value_type, default))
        self._set_graph(replace(self._graph, variables=(*self._graph.variables, variable)))
        return self

    def add_step(
        self, step_id: str, function: Callable[..., object], /, *args: object, **kwargs: object
    ) -> Workflow:
        """A step that names no input reads the output of the step before it."""
        arguments = StepArguments(args, kwargs)
        call = build_step_call(self._graph, step_id, function, arguments)
        self._set_graph(replace(self._graph, steps=(*self._graph.steps, call)))
        return self

    def write(self, path: str | os.PathLike[str]) -> Workflow:
        target = Path(path)
        module = build_module_text(self._graph, target.name)
        target.write_text(module, encoding="utf-8", newline="\n")
        return self

    def copy(self) -> Workflow:
        copied = Workflow(self._graph.name)
        # Safe to share: the graph is frozen, and add_step and add_variable copy every value.
        copied._graph = self._graph
        return copied

    def _set_graph(self, graph: WorkflowGraph) -> None:
        validate_module_names(graph)
        self._graph = graph
