from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import uuid4

from tz_ps_datawarehouse import IdempotencyConflictError, WorkflowRunStore
from tz_ps_models import (
    NetworkRef,
    RecordResult,
    RequiredStep,
    StepRecord,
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
from tz_ps_workflow._recording_runs import build_recording_run_finder
from tz_ps_workflow._registry import discover_steps
from tz_ps_workflow._run import RunContents, WorkflowRun
from tz_ps_workflow._run_ends import build_run_end, find_run_end, set_run_end
from tz_ps_workflow._run_solve_params import SolveParamsByFramework, build_run_solve_params
from tz_ps_workflow._run_starts import RunStart, load_run_start
from tz_ps_workflow._run_values import (
    build_continued_run_values,
    build_run_from_values,
    build_run_values,
    build_stored_run_values,
    serialize_run_values,
)
from tz_ps_workflow._step_outputs import StepOutputs
from tz_ps_workflow._step_previews import StepPreviews
from tz_ps_workflow._stop_keys import validate_start_key, validate_stop_key
from tz_ps_workflow._stored_code import write_module_text
from tz_ps_workflow._stored_runs import build_output_types, list_step_calls, load_stored_run
from tz_ps_workflow.errors import (
    EarlierOutputNotFoundError,
    EarlierRunNotEndedError,
    EarlierRunNotStoredError,
    EarlierRunOfAnotherWorkflowError,
    TypeMismatchError,
)


@dataclass(frozen=True)
class RunArguments:
    """``workflow_version_id`` names the stored version the run runs, and is ``None`` for a
    run of a builder that no project stores. Every refused value comes back in one error,
    and a network variable takes the current version alone. ``start`` is the start of a run
    from a step, which ``run_workflow_from`` checked."""

    project: str
    values: Mapping[str, object]
    solve_params: SolveParamsByFramework
    workflow_version_id: str | None = None
    up_to: str | None = None
    start: RunStart = RunStart(None)


@dataclass(frozen=True)
class RunFromArguments:
    """``project`` and ``workflow_version_id`` are the stored workflow the new run belongs
    to. They are not taken from the earlier run, which may be of another project's workflow
    of the same name, or of an older version of this one."""

    step_key: object
    values: Mapping[str, object]
    solve_params: SolveParamsByFramework | None
    up_to: str | None
    project: str | None = None
    workflow_version_id: str | None = None


def run_workflow_from(
    graph: WorkflowGraph,
    earlier: object,
    arguments: RunFromArguments,
    *,
    idempotency_key: str | None = None,
) -> WorkflowRun:
    store = get_workflow_run_store()
    record = _get_ended_record(store, earlier)
    project = _read_project(record, arguments.project)
    _validate_same_workflow(record, graph, project)
    step_key = validate_start_key(graph, arguments.step_key)
    _record_the_earlier_outputs_used(store, record.run_id)
    start = load_run_start(store, graph, earlier_run_id=record.run_id, step_key=step_key)
    start.validate_passes_ran(step_key, "the run starts from")
    outputs = StepOutputs(record.run_id, get_object_store(), build_output_types(graph))
    start.validate_earlier_outputs(graph, outputs)
    request = record.request
    values = build_run_from_values(graph, request.values, arguments.values)
    solve_params = (
        request.solve_params if arguments.solve_params is None else arguments.solve_params
    )
    run_arguments = RunArguments(
        project,
        values,
        solve_params,
        workflow_version_id=(
            arguments.workflow_version_id
            if arguments.workflow_version_id is not None
            else request.workflow_version_id
        ),
        up_to=arguments.up_to,
        start=start,
    )
    return run_workflow(graph, run_arguments, idempotency_key=idempotency_key)


def _read_project(record: WorkflowRunRecord, named: str | None) -> str:
    """The project the new run belongs to. A run that the store held before it recorded its
    project names none, and a run from a step runs in the project of the run it continues."""
    project = named if named is not None else record.request.project
    if project is None:
        raise EarlierRunNotStoredError(
            f"the earlier run {record.run_id!r} names no project, and a run from a step runs in "
            "the project of the run that it continues"
        )
    return project


def _validate_same_workflow(record: WorkflowRunRecord, graph: WorkflowGraph, project: str) -> None:
    """Two projects can each hold a workflow of one name, so the name alone is not the
    workflow."""
    request = record.request
    if request.workflow_name != graph.name or request.project != project:
        raise EarlierRunOfAnotherWorkflowError(
            f"the earlier run {record.run_id!r} is a run of the workflow "
            f"{request.workflow_name!r} of the project {request.project!r}, and a run from a "
            f"step reuses the outputs of a run of {graph.name!r} of {project!r}"
        )


def _record_the_earlier_outputs_used(store: WorkflowRunStore, run_id: str) -> None:
    """A start is a use of the earlier run's outputs, so it keeps them another cache time.
    The sweep marks before it discards, and its mark is guarded on the use not having moved,
    so one of the two is always refused: a start that passes here holds outputs that no sweep
    can take before the new run's own row holds them."""
    if store.record_outputs_used(run_id, datetime.now(UTC)) is RecordResult.CONFLICT:
        raise EarlierOutputNotFoundError(
            f"the step outputs of the earlier run {run_id!r} are deleted, and a run from a "
            "step reuses them where they are; a sweep deletes them a cache time after their "
            "last use"
        )


def _get_ended_record(store: WorkflowRunStore, earlier: object) -> WorkflowRunRecord:
    if not isinstance(earlier, WorkflowRun):
        raise TypeMismatchError(f"the run starts from {earlier!r}, which is not a WorkflowRun")
    record = store.get(earlier.run_id)
    if not record.status.is_terminal:
        raise EarlierRunNotEndedError(
            f"the earlier run {record.run_id!r} is {record.status.value}, and a run from a step "
            "reuses the outputs of a run that has ended"
        )
    return record


def run_workflow(
    graph: WorkflowGraph, arguments: RunArguments, *, idempotency_key: str | None = None
) -> WorkflowRun:
    """Checks the project, the step key to stop after, the steps and the values before
    anything runs, and answers once the store holds the run and the durable runtime has it. A
    key the store already holds answers that run, and this call submits nothing."""
    project = _validate_project(arguments.project)
    held = _find_run_already_held(idempotency_key)
    if held is not None and idempotency_key is not None:
        _validate_retry_matches(held, graph, arguments, idempotency_key)
        return _build_handle(get_workflow_run_store(), held)
    up_to_step_key = validate_stop_key(graph, arguments.up_to)
    if up_to_step_key is not None:
        arguments.start.validate_passes_ran(up_to_step_key, "the run stops after")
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
        up_to_step_key=up_to_step_key,
        from_run_id=arguments.start.from_run_id,
        from_step_key=arguments.start.step_key,
    )
    recorded = store.create(
        run_id, request, executor_id=executor.executor_id, idempotency_key=idempotency_key
    )
    if recorded.run_id != run_id:
        return _build_handle(store, recorded)
    ended = build_run_end(run_id)
    try:
        executor.submit_workflow_run(run_id)
    except Exception as error:
        store.record_outcome(
            run_id, executor.executor_id, WorkflowRunStatus.FAILED, note=f"not submitted: {error}"
        )
        set_run_end(run_id)
        raise
    finder = _build_recording_runs(store, recorded)
    outputs = StepOutputs(run_id, get_object_store(), build_output_types(graph), finder)
    contents = RunContents(graph, values, run_params, outputs)
    previews = StepPreviews(run_id, get_object_store(), finder)
    projects = Project.build_default_factory()
    return WorkflowRun(
        run_id, store, previews, projects, lambda: contents, ended, read_takeover_seconds()
    )


def _build_handle(store: WorkflowRunStore, record: WorkflowRunRecord) -> WorkflowRun:
    """A handle to a run this call did not start, read from storage, as a retry under a key
    the store already holds gets."""
    run_id = record.run_id
    return WorkflowRun(
        run_id,
        store,
        StepPreviews(run_id, get_object_store(), _build_recording_runs(store, record)),
        Project.build_default_factory(),
        lambda: _load_contents(store, run_id),
        find_run_end(run_id),
        read_takeover_seconds(),
    )


def _build_recording_runs(
    store: WorkflowRunStore, record: WorkflowRunRecord
) -> Callable[[str], str] | None:
    return build_recording_run_finder(record, _OwnSteps(store, record.run_id).list_steps, store)


def _build_handle_outputs(
    store: WorkflowRunStore, record: WorkflowRunRecord, graph: WorkflowGraph
) -> StepOutputs:
    finder = _build_recording_runs(store, record)
    return StepOutputs(record.run_id, get_object_store(), build_output_types(graph), finder)


class _OwnSteps:
    """The rows of one run, read again at each read until the run has ended, as a reused row
    can come after the first."""

    def __init__(self, store: WorkflowRunStore, run_id: str) -> None:
        self._store = store
        self._run_id = run_id
        self._ended_steps: list[StepRecord] | None = None

    def list_steps(self) -> list[StepRecord]:
        if self._ended_steps is not None:
            return self._ended_steps
        # The status goes first, so the rows read after an end are the last rows of the run.
        is_ended = self._store.get(self._run_id).status.is_terminal
        steps = self._store.list_steps(self._run_id)
        if is_ended:
            self._ended_steps = steps
        return steps


def get_workflow_run(run_id: str) -> WorkflowRun:
    """A handle to a run that any process started, read from storage. It starts the durable
    runtime, so this process can continue an unfinished run. Raises
    WorkflowRunNotFoundError. The values, the outputs and the node and pass statuses raise the
    error of stored code that this process cannot parse, and the status reads still."""
    get_runner()
    store = get_workflow_run_store()
    return _build_handle(store, store.get(run_id))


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
        finder = _build_recording_runs(self.store, record)
        return WorkflowRun(
            run_id,
            self.store,
            StepPreviews(run_id, self.object_store, finder),
            self.projects,
            lambda: _build_contents(record, self.object_store, finder),
            None,
            self.takeover_seconds,
        )


def _build_contents(
    record: WorkflowRunRecord, object_store: ObjectStore, finder: Callable[[str], str] | None
) -> RunContents:
    stored = load_stored_run(record, object_store)
    return RunContents(
        stored.graph,
        stored.values,
        stored.solve_params,
        stored.build_outputs(object_store, finder),
    )


def _load_contents(store: WorkflowRunStore, run_id: str) -> RunContents:
    record = store.get(run_id)
    stored = load_stored_run(record, get_object_store())
    outputs = _build_handle_outputs(store, record, stored.graph)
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
        request.up_to_step_key,
        request.from_run_id,
        request.from_step_key,
    )


def _build_asked_identity(graph: WorkflowGraph, arguments: RunArguments) -> tuple[object, ...]:
    return (
        arguments.project,
        graph.name,
        {
            name: dict(params)
            for name, params in build_run_solve_params(arguments.solve_params).items()
        },
        validate_stop_key(graph, arguments.up_to),
        arguments.start.from_run_id,
        arguments.start.step_key,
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
    if arguments.start.step_key is not None:
        return build_continued_run_values(graph, arguments.values)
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
