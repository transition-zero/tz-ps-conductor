from __future__ import annotations

import types
from collections.abc import Callable
from dataclasses import dataclass
from typing import cast

from tz_ps_models import WorkflowRunRecord
from tz_ps_ports import ObjectStore

from tz_ps_workflow._graph import StepCall, WorkflowGraph, iterate_steps
from tz_ps_workflow._module_parser import parse_generated_text
from tz_ps_workflow._names import build_python_name
from tz_ps_workflow._run_solve_params import SolveParamsByFramework
from tz_ps_workflow._run_values import parse_run_values
from tz_ps_workflow._step_outputs import StepOutputs
from tz_ps_workflow._stored_code import read_module_text
from tz_ps_workflow._types import get_return_type


@dataclass(frozen=True)
class StoredRun:
    """A run as storage holds it: its code read back into its graph, its values and its
    solve params."""

    record: WorkflowRunRecord
    graph: WorkflowGraph
    text: str
    values: dict[str, object]
    solve_params: SolveParamsByFramework

    def build_outputs(self, object_store: ObjectStore) -> StepOutputs:
        return StepOutputs(self.record.run_id, object_store, build_output_types(self.graph))

    def load_entry_function(self) -> Callable[..., object]:
        return load_entry_function(self.graph, self.text)


def load_stored_run(record: WorkflowRunRecord, object_store: ObjectStore) -> StoredRun:
    """Accepts the stored module only when it is the exact text that the generator writes, so
    no other Python from storage runs. Raises StoredModuleNotFoundError,
    StoredModuleChangedError or NotGeneratedCodeError."""
    text = read_module_text(object_store, record.request.code_hash)
    graph = parse_generated_text(text)
    values = parse_run_values(graph, record.request.values)
    return StoredRun(record, graph, text, values, record.request.solve_params)


def build_output_types(graph: WorkflowGraph) -> dict[str, object]:
    return {step.step_id: get_return_type(step.function) for step in list_step_calls(graph)}


def list_step_calls(graph: WorkflowGraph) -> list[StepCall]:
    return [step for step in iterate_steps(graph.steps) if isinstance(step, StepCall)]


def load_entry_function(graph: WorkflowGraph, text: str) -> Callable[..., object]:
    """Runs ``text``, which ``graph`` generates, as the module of a run."""
    python_name = build_python_name(graph.name)
    module = types.ModuleType(python_name)
    exec(compile(text, f"<workflow {graph.name}>", "exec"), module.__dict__)
    return cast(Callable[..., object], module.__dict__[python_name])
