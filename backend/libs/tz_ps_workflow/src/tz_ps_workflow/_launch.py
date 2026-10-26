from __future__ import annotations

from collections.abc import Mapping
from uuid import uuid4

from pydantic import JsonValue
from tz_ps_models import WorkflowRunRequest, WorkflowRunStatus

from tz_ps_composer.dependencies import (
    get_object_store,
    get_runner,
    get_workflow_run_executor,
    get_workflow_run_store,
)
from tz_ps_workflow._generator import build_module_text
from tz_ps_workflow._graph import WorkflowGraph
from tz_ps_workflow._names import build_python_name
from tz_ps_workflow._registry import discover_steps
from tz_ps_workflow._run import WorkflowRun
from tz_ps_workflow._run_ends import expect_run_end, find_run_end, signal_run_end
from tz_ps_workflow._run_solve_params import SolveParamsByFramework, build_run_solve_params
from tz_ps_workflow._run_values import build_run_values, serialize_run_values
from tz_ps_workflow._step_outputs import StepOutputs
from tz_ps_workflow._stored_code import write_module_text
from tz_ps_workflow._stored_runs import build_output_types, list_step_calls, load_stored_run


def run_workflow(
    graph: WorkflowGraph, given: Mapping[str, object], solve_params: SolveParamsByFramework
) -> WorkflowRun:
    """Checks the steps and the values before anything runs, and answers once the store
    holds the run and the durable runtime has it."""
    _validate_usable_steps(graph)
    values = build_run_values(graph, given)
    run_params = build_run_solve_params(solve_params)
    text = build_module_text(graph, f"{build_python_name(graph.name)}.py")
    executor = get_workflow_run_executor()
    store = get_workflow_run_store()
    code_hash = write_module_text(get_object_store(), text)
    run_id = uuid4().hex
    request = _build_request(code_hash, serialize_run_values(graph, values), run_params)
    store.create(run_id, request, executor_id=executor.executor_id)
    ended = expect_run_end(run_id)
    try:
        executor.submit_workflow_run(run_id)
    except Exception as error:
        store.record_outcome(
            run_id, executor.executor_id, WorkflowRunStatus.FAILED, note=f"not submitted: {error}"
        )
        signal_run_end(run_id)
        raise
    outputs = StepOutputs(run_id, get_object_store(), build_output_types(graph))
    return WorkflowRun(run_id, values, run_params, store, outputs, ended)


def get_workflow_run(run_id: str) -> WorkflowRun:
    """A handle to a run that any process started, read from storage. It starts the durable
    runtime, so this process can continue an unfinished run. Raises
    WorkflowRunNotFoundError, and the error of stored code that cannot run."""
    get_runner()
    store = get_workflow_run_store()
    stored = load_stored_run(store.get(run_id), get_object_store())
    outputs = stored.build_outputs(get_object_store())
    return WorkflowRun(
        run_id, stored.values, stored.solve_params, store, outputs, find_run_end(run_id)
    )


def _validate_usable_steps(graph: WorkflowGraph) -> None:
    registry = discover_steps()
    for step in list_step_calls(graph):
        registry.validate_usable_step(step.function)


def _build_request(
    code_hash: str, values: Mapping[str, JsonValue], solve_params: SolveParamsByFramework
) -> WorkflowRunRequest:
    return WorkflowRunRequest(code_hash=code_hash, values=values, solve_params=solve_params)
