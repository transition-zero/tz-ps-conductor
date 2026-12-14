from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from uuid import uuid4

from pydantic import JsonValue
from tz_ps_datawarehouse import (
    IdempotencyConflictError,
    WorkflowNotFoundError,
    WorkflowRunFilter,
    WorkflowRunInProgressError,
    WorkflowRunStore,
)
from tz_ps_datawarehouse.renames import RenameTimeline, build_rename_timeline
from tz_ps_models import (
    NetworkKey,
    NetworkRef,
    RecordResult,
    RequiredStep,
    StepRecord,
    WorkflowKey,
    WorkflowRunRecord,
    WorkflowRunRequest,
    WorkflowRunStatus,
)
from tz_ps_ports import ObjectStore

from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import (
    get_object_store,
    get_runner,
    get_warehouse,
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
from tz_ps_workflow._stop_keys import read_start_key, validate_start_key, validate_stop_key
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
    from a step, which ``run_workflow_from`` checked. ``earlier_values`` are the values of
    the run that ``start`` continues, which a variable the caller leaves out takes its value
    from. ``workflow_name`` is the name the run records, the graph's when ``None``: a stored
    version's code can hold a name the workflow has moved away from.
    ``workflow_first_version_id`` is the stored workflow's first version, which keys the guard
    of one live run for each workflow, and ``workflow_version_ids`` every version of it, read
    with the first: a run the store held before it recorded first versions holds the
    workflow by its version alone."""

    project: str
    values: Mapping[str, object]
    solve_params: SolveParamsByFramework
    workflow_version_id: str | None = None
    workflow_name: str | None = None
    workflow_first_version_id: str | None = None
    workflow_version_ids: frozenset[str] = frozenset()
    up_to: str | None = None
    start: RunStart = RunStart(None)
    earlier_values: Mapping[str, JsonValue] = field(default_factory=dict)


@dataclass(frozen=True)
class RunFromArguments:
    """``project`` and ``workflow_name`` are the key of the stored workflow the caller opened,
    and are ``None`` for a run of a builder. They are the check that the earlier run is a run
    of that workflow, and ``project`` is also the project the run itself runs in; a run of a
    builder runs in the project of the run it continues. The name is the name the workflow is
    stored under, which a move leaves behind in the code of the versions it took, so it is not
    the name the graph holds. The version is the one the new run records, and a run of a
    builder records none, because the code that runs is the builder's. The first version and
    the versions are the workflow's, as ``RunArguments`` describes."""

    step_key: object
    values: Mapping[str, object]
    solve_params: SolveParamsByFramework | None
    up_to: str | None
    project: str | None = None
    workflow_name: str | None = None
    workflow_version_id: str | None = None
    workflow_first_version_id: str | None = None
    workflow_version_ids: frozenset[str] = frozenset()


def run_workflow_from(
    graph: WorkflowGraph,
    earlier: object,
    arguments: RunFromArguments,
    *,
    idempotency_key: str | None = None,
) -> WorkflowRun:
    """Answers the run a key already holds before it checks the earlier run, because a retry
    asks for that run and not for a start: an edit that took the start key away, and a sweep
    of the outputs the first start reused, must not refuse it."""
    store = get_workflow_run_store()
    record = _get_record(store, earlier)
    request = record.request
    # Read for every start: a run that names no project names no workflow either, and
    # that refusal says so, where the workflow check would name the project instead.
    earlier_project = _get_earlier_project(record)
    project = arguments.project if arguments.project is not None else earlier_project
    solve_params = (
        request.solve_params if arguments.solve_params is None else arguments.solve_params
    )
    held = _find_run_already_held(idempotency_key)
    if held is not None and idempotency_key is not None:
        retried = _build_retry_arguments(record, project, solve_params, arguments)
        _validate_retry_matches(held, graph, retried, idempotency_key)
        return _build_handle(store, held)
    _validate_same_workflow(record, graph, arguments)
    _validate_the_earlier_run_is_stored(record, arguments.workflow_version_id)
    _validate_the_earlier_run_ended(record)
    step_key = validate_start_key(graph, arguments.step_key)
    _record_the_earlier_outputs_used(store, record.run_id)
    start = load_run_start(store, graph, earlier_run_id=record.run_id, step_key=step_key)
    start.validate_passes_ran(step_key, "the run starts from")
    outputs = StepOutputs(record.run_id, get_object_store(), build_output_types(graph))
    start.validate_earlier_outputs(graph, outputs)
    run_arguments = RunArguments(
        project,
        arguments.values,
        solve_params,
        workflow_version_id=arguments.workflow_version_id,
        workflow_name=arguments.workflow_name,
        workflow_first_version_id=arguments.workflow_first_version_id,
        workflow_version_ids=arguments.workflow_version_ids,
        up_to=arguments.up_to,
        start=start,
        earlier_values=_build_earlier_values(graph, record),
    )
    return run_workflow(graph, run_arguments, idempotency_key=idempotency_key)


def _build_retry_arguments(
    record: WorkflowRunRecord,
    project: str,
    solve_params: SolveParamsByFramework,
    arguments: RunFromArguments,
) -> RunArguments:
    """The request as the caller asked for it, for the comparison against the run a key
    already holds. The start key goes in as the caller gave it, because the check that the
    graph still holds it belongs to a start."""
    return RunArguments(
        project,
        arguments.values,
        solve_params,
        workflow_version_id=arguments.workflow_version_id,
        workflow_name=arguments.workflow_name,
        workflow_first_version_id=arguments.workflow_first_version_id,
        up_to=arguments.up_to,
        start=RunStart(read_start_key(arguments.step_key), record.run_id),
    )


def _build_earlier_values(graph: WorkflowGraph, record: WorkflowRunRecord) -> dict[str, JsonValue]:
    """The values of the earlier run, with each network under the name it has now: a rename
    of the project or of the network since that run leaves the record naming a network that
    no project holds, and the run named the network that the rename moved."""
    timeline = _build_rename_timeline()
    return {
        name: _build_network_under_its_current_name(timeline, value, record.created_at)
        if _is_network_value(graph, name)
        else value
        for name, value in record.request.values.items()
    }


def _build_rename_timeline() -> RenameTimeline:
    warehouse = get_warehouse()
    return build_rename_timeline(
        warehouse.projects.list_aliases(), warehouse.networks.list_aliases()
    )


def _is_network_value(graph: WorkflowGraph, name: str) -> bool:
    variable = graph.find_variable(name)
    return variable is not None and variable.value_type is NetworkRef


def _build_network_under_its_current_name(
    timeline: RenameTimeline, value: JsonValue, as_of: datetime
) -> JsonValue:
    if not isinstance(value, Mapping):
        return value
    key = _read_network_key(value)
    current = None if key is None else timeline.find_current_key(key, as_of=as_of)
    if current is None:
        return value
    return {**value, "project": current.project, "name": current.name}


def _read_network_key(value: object) -> NetworkKey | None:
    """The network a value names, in the two forms the comparison meets it: the ``NetworkRef``
    a caller gives, and the JSON object a start stored."""
    if isinstance(value, NetworkRef):
        return NetworkKey(project=value.project, name=value.name)
    if isinstance(value, Mapping) and {"project", "name"} <= set(value):
        return NetworkKey(project=str(value["project"]), name=str(value["name"]))
    return None


def _get_earlier_project(record: WorkflowRunRecord) -> str:
    """Read before the workflow check, because a record that the store held before it
    recorded its project names no workflow either, and the project is what a run from a step
    continues."""
    project = record.request.project
    if project is None:
        raise EarlierRunNotStoredError(
            f"the earlier run {record.run_id!r} names no project, and a run from a step runs in "
            "the project of the run that it continues"
        )
    return project


def _validate_same_workflow(
    record: WorkflowRunRecord, graph: WorkflowGraph, arguments: RunFromArguments
) -> None:
    """A name is not a workflow: two projects can each hold one of the same name, a move
    writes the new name into no version it took, and it frees the old name for the next
    workflow. A version id is the workflow, because a move keeps every one of them and a
    workflow that takes a freed name has its own."""
    request = record.request
    if _is_run_of_this_workflow(record, graph, arguments):
        return
    raise EarlierRunOfAnotherWorkflowError(
        f"the earlier run {record.run_id!r} is a run of the workflow "
        f"{request.workflow_name!r} of the project {request.project!r} at the version "
        f"{request.workflow_version_id!r}, and a run from a step reuses the outputs of a run "
        f"of a version of {graph.name!r} of {arguments.project!r}"
    )


def _is_run_of_this_workflow(
    record: WorkflowRunRecord, graph: WorkflowGraph, arguments: RunFromArguments
) -> bool:
    """A run of a builder names no version, and a builder is no stored workflow, so the name
    is all there is to compare. ``_validate_the_earlier_run_is_stored`` is what refuses a run
    of a builder to a start of a stored version."""
    key = _build_workflow_key(arguments)
    version_id = record.request.workflow_version_id
    if key is None or version_id is None:
        return record.request.workflow_name == graph.name
    return version_id in _list_version_ids(key)


def _build_workflow_key(arguments: RunFromArguments) -> WorkflowKey | None:
    if arguments.project is None or arguments.workflow_name is None:
        return None
    return WorkflowKey(arguments.project, arguments.workflow_name)


def _list_version_ids(key: WorkflowKey) -> set[str]:
    return {version.version_id for version in get_warehouse().workflows.list_versions(key)}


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


def _get_record(store: WorkflowRunStore, earlier: object) -> WorkflowRunRecord:
    if not isinstance(earlier, WorkflowRun):
        raise TypeMismatchError(f"the run starts from {earlier!r}, which is not a WorkflowRun")
    return store.get(earlier.run_id)


def _validate_the_earlier_run_is_stored(
    record: WorkflowRunRecord, workflow_version_id: str | None
) -> None:
    """A run of a builder names no version, and its code is not the stored version's even
    where the two share a project and a name, so a run of a stored version reuses nothing
    that it recorded."""
    if workflow_version_id is None or record.request.workflow_version_id is not None:
        return
    raise EarlierRunNotStoredError(
        f"the earlier run {record.run_id!r} names no stored version of "
        f"{record.request.workflow_name!r}, and a run from a step of a stored workflow reuses "
        "the outputs of a run of a version"
    )


def _validate_the_earlier_run_ended(record: WorkflowRunRecord) -> None:
    """Checked after the refusals that hold whatever the run does, so a caller that waits for
    the run to end does not then meet one of them."""
    if not record.status.is_terminal:
        raise EarlierRunNotEndedError(
            f"the earlier run {record.run_id!r} is {record.status.value}, and a run from a step "
            "reuses the outputs of a run that has ended"
        )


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
    _validate_no_live_run_without_a_first_version(project, graph, arguments)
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
        workflow_name=_read_workflow_name(graph, arguments),
        workflow_version_id=arguments.workflow_version_id,
        workflow_first_version_id=arguments.workflow_first_version_id,
        code_hash=code_hash,
        values=serialize_run_values(graph, values),
        steps=steps,
        solve_params=run_params,
        up_to_step_key=up_to_step_key,
        from_run_id=arguments.start.from_run_id,
        from_step_key=arguments.start.step_key,
        given_variable_names=tuple(arguments.values.keys()),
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


def _validate_no_live_run_without_a_first_version(
    project: str, graph: WorkflowGraph, arguments: RunArguments
) -> None:
    """The store's guard keys on the first version, which a run started before the store
    recorded it does not name, so such a run that is still live is looked for here. No new
    run is recorded without one, so a run that passes this check cannot meet one later."""
    if arguments.workflow_first_version_id is None:
        return
    # Keyed on the versions alone: a rename of the project since leaves such a run under the
    # project name it recorded.
    live = get_workflow_run_store().list(
        WorkflowRunFilter(is_live=True, workflow_version_ids=arguments.workflow_version_ids)
    )
    for record in live:
        if record.request.workflow_first_version_id is None:
            key = WorkflowKey(project, _read_workflow_name(graph, arguments))
            raise WorkflowRunInProgressError(key, record.run_id)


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
    """A key answers its first run only for the same request. The comparison reads the values
    the two requests gave, and not the values the runs hold: a value that the first start took
    from the earlier run is the same value for both, because that run has ended. It leaves out
    what resolution decides: the version a ``NetworkRef`` with none pins, and the stop key
    against the graph, because a save between a start and its retry is not a change the
    caller made."""
    comparison = _ValueComparison(graph, _build_rename_timeline(), held.created_at)
    stored_values = held.request.values
    differs = any(
        not comparison.is_same(name, stored_values[name], value)
        for name, value in arguments.values.items()
        if name in stored_values
    )
    if (
        differs
        or not _is_retry_of_this_workflow(held, graph, arguments)
        or _build_retry_identity(held) != _build_asked_identity(arguments)
    ):
        raise IdempotencyConflictError(idempotency_key)


def _is_retry_of_this_workflow(
    held: WorkflowRunRecord, graph: WorkflowGraph, arguments: RunArguments
) -> bool:
    """A stored workflow is the same workflow under any name a rename gave it, and another
    one under the name it left, so a start of one compares the first version, which no
    rename changes. A run the store held before it recorded first versions belongs to the
    asked workflow when that workflow holds its version. A builder has only its name."""
    request = held.request
    asked_name = _read_workflow_name(graph, arguments)
    asked_first = arguments.workflow_first_version_id
    if asked_first is None or request.workflow_version_id is None:
        return request.workflow_name == asked_name
    if request.workflow_first_version_id is not None:
        return request.workflow_first_version_id == asked_first
    try:
        return request.workflow_version_id in _list_version_ids(
            WorkflowKey(arguments.project, asked_name)
        )
    except WorkflowNotFoundError:
        return False


@dataclass(frozen=True)
class _ValueComparison:
    """Compares one value the first start stored with the value a retry asks for. Each
    network reads under the name it has now, on both sides: a rename after that start moved
    the network, and the caller names it either way."""

    graph: WorkflowGraph
    timeline: RenameTimeline
    as_of: datetime

    def is_same(self, name: str, stored: object, asked: object) -> bool:
        """A ``NetworkRef`` the caller gives with no version is the same value whatever
        version the start pinned. One that names a version is part of the request, because a
        run from a step can ask for a version that is not the network's current one."""
        if all(_build_comparable_value(asked) != key for key in self._read_keys(name, stored)):
            return False
        version = _read_version(asked)
        return version is None or version == _read_version(stored)

    def _read_keys(self, name: str, stored: object) -> tuple[object, ...]:
        """The key the first start stored, and the key that network has now where a rename
        moved it. Both, because a retry can name it either way, and an inherited value comes
        in under the name it has now: reading that name through the renames again would move
        it to the network that took the name this one left."""
        comparable = _build_comparable_value(stored)
        key = _read_network_key(stored) if _is_network_value(self.graph, name) else None
        current = None if key is None else self.timeline.find_current_key(key, as_of=self.as_of)
        if current is None:
            return (comparable,)
        return (comparable, (current.project, current.name))


def _read_version(value: object) -> str | None:
    """The version a ``NetworkRef`` names, as the caller gave it or as the store holds it."""
    if isinstance(value, NetworkRef):
        return value.version_id
    if isinstance(value, Mapping):
        named = value.get("version_id")
        return named if isinstance(named, str) else None
    return None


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
    make. The variables the request gave a value for are part of it, because a name the first
    start left out took the earlier run's value and a name a retry gives takes the caller's,
    and a run the store held before it recorded them names none, so a retry of it is refused."""
    request = held.request
    return (
        request.project,
        request.given_variable_names,
        {name: dict(params) for name, params in request.solve_params.items()},
        request.up_to_step_key,
        request.from_run_id,
        request.from_step_key,
    )


def _read_workflow_name(graph: WorkflowGraph, arguments: RunArguments) -> str:
    return graph.name if arguments.workflow_name is None else arguments.workflow_name


def _build_asked_identity(arguments: RunArguments) -> tuple[object, ...]:
    return (
        arguments.project,
        tuple(sorted(arguments.values.keys())),
        {
            name: dict(params)
            for name, params in build_run_solve_params(arguments.solve_params).items()
        },
        arguments.up_to,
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
        inherited = build_run_from_values(graph, arguments.earlier_values, arguments.values)
        return build_run_values(graph, inherited)
    if arguments.start.step_key is None:
        return build_stored_run_values(graph, arguments.values)
    return build_continued_run_values(graph, arguments.values, arguments.earlier_values)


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
