from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from uuid import uuid4

from tz_ps_datawarehouse import IdempotencyConflictError, WorkflowRunStore
from tz_ps_models import (
    NetworkRef,
    RequiredStep,
    WorkflowRunRecord,
    WorkflowRunRequest,
    WorkflowRunStatus,
)
from tz_ps_ports import ObjectStore

from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import (
    get_object_store,
    get_runner,
    get_workflow_run_executor,
    get_workflow_run_store,
    read_takeover_seconds,
)
from tz_ps_conductor.project import ProjectFactory
from tz_ps_workflow._generator import build_stored_module_text
from tz_ps_workflow._graph import WorkflowGraph
from tz_ps_workflow._registry import discover_steps
from tz_ps_workflow._run import RunContents, WorkflowRun
from tz_ps_workflow._run_ends import build_run_end, find_run_end, set_run_end
from tz_ps_workflow._run_solve_params import SolveParamsByFramework, build_run_solve_params
from tz_ps_workflow._run_values import (
    build_run_values,
    build_stored_run_values,
    serialize_run_values,
)
from tz_ps_workflow._step_outputs import StepOutputs
from tz_ps_workflow._step_previews import StepPreviews
from tz_ps_workflow._stored_code import write_module_text
from tz_ps_workflow._stored_runs import build_output_types, list_step_calls, load_stored_run
from tz_ps_workflow.errors import TypeMismatchError


@dataclass(frozen=True)
class RunArguments:
    """``workflow_version_id`` names the stored version the run runs, and is ``None`` for a
    run of a builder that no project stores. Every refused value comes back in one error,
    and a network variable takes the current version alone."""

    project: str
    values: Mapping[str, object]
    solve_params: SolveParamsByFramework
    workflow_version_id: str | None = None


def run_workflow(
    graph: WorkflowGraph, arguments: RunArguments, *, idempotency_key: str | None = None
) -> WorkflowRun:
    """Checks the project, the steps and the values before anything runs, and answers once
    the store holds the run and the durable runtime has it. A key the store already holds
    answers that run, and this call submits nothing."""
    project = _validate_project(arguments.project)
    held = _find_run_already_held(idempotency_key)
    if held is not None and idempotency_key is not None:
        _validate_retry_matches(held, graph, arguments, idempotency_key)
        return _build_handle(get_workflow_run_store(), held.run_id)
    steps = build_required_steps(graph)
    values = _build_values(graph, arguments)
    run_params = build_run_solve_params(arguments.solve_params)
    text = build_stored_module_text(graph)
    executor = get_workflow_run_executor()
    store = get_workflow_run_store()
    code_hash = write_module_text(get_object_store(), text)
    run_id = uuid4().hex
    request = WorkflowRunRequest(
        project=project,
        workflow_name=graph.name,
        workflow_version_id=arguments.workflow_version_id,
        code_hash=code_hash,
        values=serialize_run_values(graph, values),
        steps=steps,
        solve_params=run_params,
    )
    recorded = store.create(
        run_id, request, executor_id=executor.executor_id, idempotency_key=idempotency_key
    )
    if recorded.run_id != run_id:
        return _build_handle(store, recorded.run_id)
    ended = build_run_end(run_id)
    try:
        executor.submit_workflow_run(run_id)
    except Exception as error:
        store.record_outcome(
            run_id, executor.executor_id, WorkflowRunStatus.FAILED, note=f"not submitted: {error}"
        )
        set_run_end(run_id)
        raise
    outputs = StepOutputs(run_id, get_object_store(), build_output_types(graph))
    contents = RunContents(graph, values, run_params, outputs)
    previews = StepPreviews(run_id, get_object_store())
    projects = Project.build_default_factory()
    return WorkflowRun(
        run_id, store, previews, projects, lambda: contents, ended, read_takeover_seconds()
    )


def _build_handle(store: WorkflowRunStore, run_id: str) -> WorkflowRun:
    """A handle to a run this call did not start, read from storage, as a retry under a key
    the store already holds gets."""
    return WorkflowRun(
        run_id,
        store,
        StepPreviews(run_id, get_object_store()),
        Project.build_default_factory(),
        lambda: _load_contents(store, run_id),
        find_run_end(run_id),
        read_takeover_seconds(),
    )


def get_workflow_run(run_id: str) -> WorkflowRun:
    """A handle to a run that any process started, read from storage. It starts the durable
    runtime, so this process can continue an unfinished run. Raises
    WorkflowRunNotFoundError. The values, the outputs and the node and pass statuses raise the
    error of stored code that this process cannot parse, and the status reads still."""
    get_runner()
    store = get_workflow_run_store()
    store.get(run_id)
    return _build_handle(store, run_id)


@dataclass(frozen=True)
class WorkflowRunHandles:
    """Hands out a handle to a run, to a caller that reads no config: the take-over limit a
    cancel needs is inside. A composition root builds one."""

    store: WorkflowRunStore
    object_store: ObjectStore
    projects: ProjectFactory
    takeover_seconds: float

    def get(self, run_id: str) -> WorkflowRun:
        """Raises WorkflowRunNotFoundError. The handle starts no durable runtime, so an await
        of it reads the store at an interval and wakes on no end of this process."""
        record = self.store.get(run_id)
        return WorkflowRun(
            run_id,
            self.store,
            StepPreviews(run_id, self.object_store),
            self.projects,
            lambda: _build_contents(record, self.object_store),
            None,
            self.takeover_seconds,
        )


def _build_contents(record: WorkflowRunRecord, object_store: ObjectStore) -> RunContents:
    stored = load_stored_run(record, object_store)
    return RunContents(
        stored.graph, stored.values, stored.solve_params, stored.build_outputs(object_store)
    )


def _load_contents(store: WorkflowRunStore, run_id: str) -> RunContents:
    stored = load_stored_run(store.get(run_id), get_object_store())
    outputs = stored.build_outputs(get_object_store())
    return RunContents(stored.graph, stored.values, stored.solve_params, outputs)


def _validate_retry_matches(
    held: WorkflowRunRecord,
    graph: WorkflowGraph,
    arguments: RunArguments,
    idempotency_key: str,
) -> None:
    """A key answers its first run only for the same request. The comparison leaves out what
    resolution decides, the pinned version of a ``NetworkRef`` and a variable the body omits,
    because those move between a start and its retry without the caller changing anything."""
    stored_values = dict(held.request.values)
    given = {
        name: _build_comparable_value(value)
        for name, value in arguments.values.items()
        if name in stored_values
    }
    differs = any(
        _build_comparable_value(stored_values[name]) != value for name, value in given.items()
    )
    if differs or _build_retry_identity(held) != _build_asked_identity(graph, arguments):
        raise IdempotencyConflictError(idempotency_key)


def _build_comparable_value(value: object) -> object:
    """A ``NetworkRef`` without the version resolution pins, so the same reference compares
    equal before and after the network advances."""
    if isinstance(value, NetworkRef):
        return (value.project, value.name)
    if isinstance(value, Mapping) and {"project", "name"} <= set(value):
        return (value["project"], value["name"])
    return value


def _build_retry_identity(held: WorkflowRunRecord) -> tuple[object, ...]:
    """The stored version is left out, as the pinned version of a ``NetworkRef`` is: a run
    of a stored workflow takes the version that is current when it starts, so a save between
    a start and its retry would otherwise refuse the retry for a change the caller did not
    make."""
    request = held.request
    return (
        request.project,
        request.workflow_name,
        {name: dict(params) for name, params in request.solve_params.items()},
    )


def _build_asked_identity(graph: WorkflowGraph, arguments: RunArguments) -> tuple[object, ...]:
    return (
        arguments.project,
        graph.name,
        {
            name: dict(params)
            for name, params in build_run_solve_params(arguments.solve_params).items()
        },
    )


def _find_run_already_held(idempotency_key: str | None) -> WorkflowRunRecord | None:
    """The run a key already holds, read before the values are resolved. A ``NetworkRef``
    with no version pins whatever is current when it is resolved, so resolving first makes a
    retry look like a different request once the network has moved on."""
    if idempotency_key is None:
        return None
    return get_workflow_run_store().find_by_idempotency_key(idempotency_key)


def _build_values(graph: WorkflowGraph, arguments: RunArguments) -> dict[str, object]:
    if arguments.workflow_version_id is None:
        return build_run_values(graph, arguments.values)
    return build_stored_run_values(graph, arguments.values)


def _validate_project(project: object) -> str:
    if not isinstance(project, str):
        raise TypeMismatchError(f"the run names the project {project!r}, which is not a str")
    Project.get(project)
    return project


def build_required_steps(graph: WorkflowGraph) -> tuple[RequiredStep, ...]:
    """Refuses a step that no run can use, before anything runs."""
    registry = discover_steps()
    required = set()
    for step in list_step_calls(graph):
        registry.validate_usable_step(step.function)
        required.add(registry.build_required_step(step.function))
    return tuple(sorted(required, key=lambda step: step.name))
