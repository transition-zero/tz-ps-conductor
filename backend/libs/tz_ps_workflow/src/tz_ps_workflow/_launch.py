from __future__ import annotations

import hashlib
import types
from collections.abc import Callable, Mapping
from typing import Final, cast
from uuid import uuid4

from pydantic import JsonValue
from tz_ps_models import WorkflowRunRequest
from tz_ps_ports import InProcessStepRecorder

from tz_ps_composer.dependencies import get_workflow_run_store
from tz_ps_workflow._engine import EngineRun, run_in_worker_thread
from tz_ps_workflow._generator import build_module_text
from tz_ps_workflow._graph import StepCall, WorkflowGraph, iterate_steps
from tz_ps_workflow._names import build_python_name
from tz_ps_workflow._registry import discover_steps
from tz_ps_workflow._run import WorkflowRun
from tz_ps_workflow._run_report import RunReport
from tz_ps_workflow._run_solve_params import SolveParamsByFramework, build_run_solve_params
from tz_ps_workflow._run_values import build_run_values, serialize_run_values

# The process that launches a run also runs it, so it is the executor of each run it holds.
_PROCESS_EXECUTOR_ID: Final = uuid4().hex


def run_workflow(
    graph: WorkflowGraph, given: Mapping[str, object], solve_params: SolveParamsByFramework
) -> WorkflowRun:
    """Checks the steps and the values before anything runs, and answers once the store
    holds the run."""
    _validate_usable_steps(graph)
    values = build_run_values(graph, given)
    run_params = build_run_solve_params(solve_params)
    text = build_module_text(graph, f"{build_python_name(graph.name)}.py")
    store = get_workflow_run_store()
    run_id = uuid4().hex
    request = _build_request(text, serialize_run_values(graph, values), run_params)
    store.create(run_id, request, executor_id=_PROCESS_EXECUTOR_ID)
    report = RunReport(run_id, _PROCESS_EXECUTOR_ID, store)
    entry = _load_entry_function(graph, text)
    run_in_worker_thread(
        EngineRun(run_id, InProcessStepRecorder(), report, entry, values, run_params)
    )
    return WorkflowRun(run_id, values, run_params, store, report.ended)


def _validate_usable_steps(graph: WorkflowGraph) -> None:
    registry = discover_steps()
    for step in iterate_steps(graph.steps):
        if isinstance(step, StepCall):
            registry.validate_usable_step(step.function)


def _build_request(
    text: str, values: Mapping[str, JsonValue], solve_params: SolveParamsByFramework
) -> WorkflowRunRequest:
    code_hash = hashlib.sha256(text.encode("utf-8")).hexdigest()
    return WorkflowRunRequest(code_hash=code_hash, values=values, solve_params=solve_params)


def _load_entry_function(graph: WorkflowGraph, text: str) -> Callable[..., object]:
    """Runs ``text``, which ``graph`` generated and nothing stored or changed, as the module
    a run executes."""
    python_name = build_python_name(graph.name)
    module = types.ModuleType(python_name)
    exec(compile(text, f"<workflow {graph.name}>", "exec"), module.__dict__)
    return cast(Callable[..., object], module.__dict__[python_name])
