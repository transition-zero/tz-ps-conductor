from __future__ import annotations

import os
from dataclasses import replace
from inspect import Parameter
from pathlib import Path
from typing import ClassVar

from tz_ps_workflow._blocks import StepBlock, validate_new_ids
from tz_ps_workflow._generator import build_module_text
from tz_ps_workflow._graph import Step, Variable, WorkflowGraph
from tz_ps_workflow._launch import start_workflow_run
from tz_ps_workflow._module_names import validate_module_names
from tz_ps_workflow._names import validate_workflow_name
from tz_ps_workflow._references import Reference
from tz_ps_workflow._run import WorkflowRun
from tz_ps_workflow._validation import validate_graph
from tz_ps_workflow._variables import build_variable


class Workflow(StepBlock):
    _first_input: ClassVar[Reference | None] = None

    def __init__(self, name: str) -> None:
        self._graph = WorkflowGraph(validate_workflow_name(name))

    def add_variable(
        self, name: str, value_type: type, *, default: object = Parameter.empty
    ) -> Workflow:
        variable = build_variable(self._graph, Variable(name, value_type, default))
        self._set_graph(replace(self._graph, variables=(*self._graph.variables, variable)))
        return self

    def write(self, path: str | os.PathLike[str]) -> Workflow:
        target = Path(path)
        module = build_module_text(self._graph, target.name)
        target.write_text(module, encoding="utf-8", newline="\n")
        return self

    def run(self, **values: object) -> WorkflowRun:
        """Answers once the run has started. A variable with no value takes its default."""
        return start_workflow_run(self._graph, values)

    def copy(self) -> Workflow:
        copied = Workflow(self._graph.name)
        # Safe to share: the graph is frozen, and every builder call copies the values it takes.
        copied._graph = self._graph
        return copied

    def _list_steps(self) -> tuple[Step, ...]:
        return self._graph.steps

    def _add_built_step(self, step: Step) -> None:
        validate_new_ids(f"the workflow {self._graph.name!r}", self._graph.steps, step)
        self._set_graph(replace(self._graph, steps=(*self._graph.steps, step)))

    def _set_graph(self, graph: WorkflowGraph) -> None:
        validate_graph(graph)
        validate_module_names(graph)
        self._graph = graph
