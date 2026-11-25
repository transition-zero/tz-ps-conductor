from __future__ import annotations

import types
from collections.abc import Callable
from dataclasses import dataclass
from typing import Final, cast

from tz_ps_models import StepPreview, WorkflowRunRecord
from tz_ps_ports import ObjectStore

from tz_ps_workflow._condition_names import (
    ConditionNames,
    build_condition_names,
    build_module_filename,
)
from tz_ps_workflow._graph import StepCall, WorkflowGraph, iterate_graph_steps
from tz_ps_workflow._module_parser import parse_stored_text
from tz_ps_workflow._names import build_python_name
from tz_ps_workflow._run_solve_params import SolveParamsByFramework
from tz_ps_workflow._run_values import parse_run_values
from tz_ps_workflow._step_outputs import OutputTypes, StepOutputs
from tz_ps_workflow._step_previews import StepPreviews
from tz_ps_workflow._stored_code import read_module_text
from tz_ps_workflow._types import get_return_type
from tz_ps_workflow._validation import build_loop_types

# A run stored before the package was renamed imports its old name. Its hash is of the
# stored text, so the line is rewritten after the hash check and before anything parses or
# runs the text.
_OLD_NETWORK_IMPORT: Final = "\nfrom tz_ps_composer import Network\n"
_NETWORK_IMPORT: Final = "\nfrom tz_ps_conductor import Network\n"


@dataclass(frozen=True)
class StoredRun:
    """A run as storage holds it: its code read back into its graph, its values and its
    solve params."""

    record: WorkflowRunRecord
    graph: WorkflowGraph
    text: str
    values: dict[str, object]
    solve_params: SolveParamsByFramework

    def build_outputs(
        self, object_store: ObjectStore, read_recording_run_id: Callable[[str], str] | None
    ) -> StepOutputs:
        output_types = build_output_types(self.graph)
        return StepOutputs(self.record.run_id, object_store, output_types, read_recording_run_id)

    def build_previews(self, object_store: ObjectStore) -> StepPreviews:
        return StepPreviews(self.record.run_id, object_store)

    def load_entry_function(self) -> Callable[..., object]:
        return load_entry_function(self.graph, self.text)

    def build_condition_names(self) -> ConditionNames:
        return build_condition_names(self.graph.name, self.text)


def load_stored_run(record: WorkflowRunRecord, object_store: ObjectStore) -> StoredRun:
    """Accepts the stored module only when it is the exact text that the generator writes for
    its graph, in either call form, with the old import line rewritten, so no other Python from
    storage runs. Raises StoredModuleNotFoundError, StoredModuleChangedError or
    NotGeneratedCodeError."""
    code = _load_stored_code(record, object_store)
    values = parse_run_values(code.graph, record.request.values)
    return StoredRun(record, code.graph, code.text, values, record.request.solve_params)


def read_run_step_preview(
    record: WorkflowRunRecord, object_store: ObjectStore, step_key: str
) -> StepPreview:
    """Parses none of the stored code. Raises StepPreviewNotFoundError."""
    return StepPreviews(record.run_id, object_store).read_preview(step_key)


def read_run_graph(record: WorkflowRunRecord, object_store: ObjectStore) -> WorkflowGraph:
    """Runs none of the stored code. Raises the parser's error, whose message says why:
    ``StoredModuleNotFoundError`` for a module that the object store does not hold,
    ``StoredModuleChangedError`` for one with another hash, ``NotGeneratedCodeError`` for one
    that is not generated code or that imports a module no entry point announces, and
    ``StepPackageBrokenError`` for an announced step module that failed to import."""
    return _load_stored_code(record, object_store).graph


def read_run_code(record: WorkflowRunRecord, object_store: ObjectStore) -> str:
    """Parses nothing. Raises ``StoredModuleNotFoundError`` or ``StoredModuleChangedError``, as
    ``read_run_graph`` does."""
    return read_module_text(object_store, record.request.code_hash)


@dataclass(frozen=True)
class _StoredCode:
    text: str
    graph: WorkflowGraph


def _load_stored_code(record: WorkflowRunRecord, object_store: ObjectStore) -> _StoredCode:
    text = read_module_text(object_store, record.request.code_hash)
    runnable = text.replace(_OLD_NETWORK_IMPORT, _NETWORK_IMPORT, 1)
    return _StoredCode(runnable, parse_stored_text(runnable))


def build_output_types(graph: WorkflowGraph) -> OutputTypes:
    loop_types = build_loop_types(graph)
    steps = {step.step_id: get_return_type(step.function) for step in list_step_calls(graph)}
    return OutputTypes({**steps, **loop_types.outputs, **loop_types.calls}, loop_types.passed)


def list_step_calls(graph: WorkflowGraph) -> list[StepCall]:
    return [step for step in iterate_graph_steps(graph) if isinstance(step, StepCall)]


def load_entry_function(graph: WorkflowGraph, text: str) -> Callable[..., object]:
    """Runs ``text``, which ``graph`` generates, as the module of a run."""
    python_name = build_python_name(graph.name)
    module = types.ModuleType(python_name)
    exec(compile(text, build_module_filename(graph.name), "exec"), module.__dict__)
    return cast(Callable[..., object], module.__dict__[python_name])
