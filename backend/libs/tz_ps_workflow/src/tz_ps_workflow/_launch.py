from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from uuid import uuid4

from tz_ps_datawarehouse import ReservedProjectError
from tz_ps_models import RequiredStep, WorkflowRunRecord, WorkflowRunRequest, WorkflowRunStatus
from tz_ps_ports import ObjectStore

from tz_ps_composer import Project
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
from tz_ps_workflow._run import RunContents, RunStores, WorkflowRun
from tz_ps_workflow._run_ends import build_run_end, find_run_end, set_run_end
from tz_ps_workflow._run_solve_params import SolveParamsByFramework, build_run_solve_params
from tz_ps_workflow._run_values import build_run_values, serialize_run_values
from tz_ps_workflow._step_outputs import StepOutputs
from tz_ps_workflow._stored_code import write_module_text
from tz_ps_workflow._stored_runs import build_output_types, list_step_calls, load_stored_run
from tz_ps_workflow.errors import TypeMismatchError


@dataclass(frozen=True)
class RunArguments:
    project: str
    values: Mapping[str, object]
    solve_params: SolveParamsByFramework


def run_workflow(graph: WorkflowGraph, arguments: RunArguments) -> WorkflowRun:
    """Checks the project, the steps and the values before anything runs, and answers once
    the store holds the run and the durable runtime has it."""
    project = _validate_project(arguments.project)
    steps = _build_required_steps(graph)
    values = build_run_values(graph, arguments.values)
    run_params = build_run_solve_params(arguments.solve_params)
    text = build_module_text(graph, f"{build_python_name(graph.name)}.py")
    executor = get_workflow_run_executor()
    store = get_workflow_run_store()
    object_store = get_object_store()
    code_hash = write_module_text(object_store, text)
    run_id = uuid4().hex
    request = WorkflowRunRequest(
        project=project,
        workflow_name=graph.name,
        code_hash=code_hash,
        values=serialize_run_values(graph, values),
        steps=steps,
        solve_params=run_params,
    )
    store.create(run_id, request, executor_id=executor.executor_id)
    ended = build_run_end(run_id)
    try:
        executor.submit_workflow_run(run_id)
    except Exception as error:
        store.record_outcome(
            run_id, executor.executor_id, WorkflowRunStatus.FAILED, note=f"not submitted: {error}"
        )
        set_run_end(run_id)
        raise
    outputs = StepOutputs(run_id, object_store, build_output_types(graph))
    contents = RunContents(values, run_params, outputs)
    return WorkflowRun(run_id, RunStores(store, object_store), lambda: contents, ended)


def get_workflow_run(run_id: str) -> WorkflowRun:
    """A handle to a run that any process started, read from storage. It starts the durable
    runtime, so this process can continue an unfinished run. Raises
    WorkflowRunNotFoundError. The values, the outputs and the node and pass statuses raise the
    error of stored code that this process cannot parse, and the status reads still."""
    get_runner()
    store = get_workflow_run_store()
    object_store = get_object_store()
    store.get(run_id)
    return WorkflowRun(
        run_id,
        RunStores(store, object_store),
        lambda: _load_contents(store.get(run_id), object_store),
        find_run_end(run_id),
    )


def _load_contents(record: WorkflowRunRecord, object_store: ObjectStore) -> RunContents:
    stored = load_stored_run(record, object_store)
    outputs = stored.build_outputs(object_store)
    return RunContents(stored.values, stored.solve_params, outputs)


def _validate_project(project: object) -> str:
    if not isinstance(project, str):
        raise TypeMismatchError(f"the run names the project {project!r}, which is not a str")
    if Project.get(project).is_reserved:
        raise ReservedProjectError(project)
    return project


def _build_required_steps(graph: WorkflowGraph) -> tuple[RequiredStep, ...]:
    """Refuses a step that no run can use, before anything runs."""
    registry = discover_steps()
    required = set()
    for step in list_step_calls(graph):
        registry.validate_usable_step(step.function)
        required.add(registry.build_required_step(step.function))
    return tuple(sorted(required, key=lambda step: step.name))
