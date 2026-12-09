from __future__ import annotations

import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta, timezone
from typing import Any

import pytest
from pydantic import ValidationError
from tz_ps_datawarehouse import (
    EmptyIdempotencyKeyError,
    ExecutorHeartbeatStore,
    IdempotencyConflictError,
    IdempotencyKeyTooLongError,
    SavedProjectSpan,
    SavedStepOutputFilter,
    WorkflowRunAlreadyExistsError,
    WorkflowRunFilter,
    WorkflowRunInProgressError,
    WorkflowRunNotFoundError,
    WorkflowRunStore,
)
from tz_ps_datawarehouse.adapters.outbound._workflow_run_records import (
    IDEMPOTENCY_KEY_BYTES,
)
from tz_ps_models import (
    NetworkRef,
    NulCharacterError,
    RecordResult,
    RunRetention,
    SavedStepOutput,
    StepRecord,
    StepStatus,
    VersionId,
    WorkflowKey,
    WorkflowRunRequest,
    WorkflowRunStatus,
)

_RUN = "run-1"

_REQUEST = WorkflowRunRequest(
    code_hash="9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    values={
        "base": {"project": "Demo", "name": "short-of-supply", "version_id": "v1"},
        "step_mw": 20.0,
        "max_passes": 3,
    },
)

_STARTED = datetime(2030, 1, 1, 12, 0, tzinfo=UTC)

_ENDED = _STARTED + timedelta(seconds=5)

# The ids sort in no order of creation, so a list that orders by run_id fails.
_RUNS_IN_ORDER_OF_CREATION = ("b", "c", "a")

_DEMO = WorkflowRunFilter(project="Demo")

_KEEPING_EVERY_RUN = [
    pytest.param((), id="no filter"),
    pytest.param((WorkflowRunFilter(),), id="a filter with no project"),
]


@pytest.fixture
def store(workflow_run_store: WorkflowRunStore) -> WorkflowRunStore:
    return workflow_run_store


def _build_running(step_key: str, started_at: datetime = _STARTED) -> StepRecord:
    return StepRecord(step_key=step_key, status=StepStatus.RUNNING, started_at=started_at)


def _build_not_started(step_key: str, started_at: datetime = _STARTED) -> StepRecord:
    return StepRecord(step_key=step_key, status=StepStatus.NOT_STARTED, started_at=started_at)


def _build_ended(step_key: str, status: StepStatus, **fields: object) -> StepRecord:
    return _build_running(step_key).model_copy(
        update={"status": status, "finished_at": _ENDED, **fields}
    )


def test_a_created_run_reads_back_queued_with_its_values_and_its_code_hash(
    store: WorkflowRunStore,
) -> None:
    # Act
    created = store.create(_RUN, _REQUEST, executor_id="executor-1")

    # Assert
    read = store.get(_RUN)
    assert read == created
    assert (read.request, read.status) == (_REQUEST, WorkflowRunStatus.QUEUED)
    assert (read.started_at, read.finished_at) == (None, None)


def test_a_created_run_reads_back_its_solve_params(store: WorkflowRunStore) -> None:
    # Arrange
    solve_params = {"PyPSA": {"threads": 8, "solver_options": {"parallel": "on"}}}
    request = _REQUEST.model_copy(update={"solve_params": solve_params})

    # Act
    store.create(_RUN, request, executor_id="executor-1")

    # Assert
    assert store.get(_RUN).request.solve_params == solve_params


def test_a_created_run_reads_back_its_project_and_its_workflow_name(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    request = _REQUEST.model_copy(update={"project": "Demo", "workflow_name": "raise-gas"})

    # Act
    store.create(_RUN, request, executor_id="executor-1")

    # Assert
    read = store.get(_RUN).request
    assert (read.project, read.workflow_name) == ("Demo", "raise-gas")


def test_a_created_run_reads_back_the_step_key_that_it_stops_after(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    request = _REQUEST.model_copy(update={"up_to_step_key": "years/7/solve"})

    # Act
    store.create(_RUN, request, executor_id="executor-1")

    # Assert
    assert store.get(_RUN).request.up_to_step_key == "years/7/solve"


def test_a_created_run_reads_back_the_earlier_run_and_the_step_key_that_it_starts_from(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    request = _REQUEST.model_copy(update={"from_run_id": "run-0", "from_step_key": "years/8"})

    # Act
    store.create(_RUN, request, executor_id="executor-1")

    # Assert
    read = store.get(_RUN).request
    assert (read.from_run_id, read.from_step_key) == ("run-0", "years/8")


def test_a_second_run_with_one_id_is_refused(store: WorkflowRunStore) -> None:
    store.create(_RUN, _REQUEST, executor_id="executor-1")

    with pytest.raises(WorkflowRunAlreadyExistsError):
        store.create(
            _RUN, _REQUEST.model_copy(update={"code_hash": "other"}), executor_id="executor-1"
        )

    assert store.get(_RUN).request == _REQUEST


def test_a_run_id_that_holds_the_nul_character_is_refused_and_writes_nothing(
    store: WorkflowRunStore,
) -> None:
    # Act
    with pytest.raises(NulCharacterError):
        store.create("run\x00", _REQUEST, executor_id="executor-1")

    # Assert
    with pytest.raises(WorkflowRunNotFoundError):
        store.get("run")


def test_an_executor_id_that_holds_the_nul_character_is_refused_and_writes_nothing(
    store: WorkflowRunStore,
) -> None:
    # Act
    with pytest.raises(NulCharacterError):
        store.create(_RUN, _REQUEST, executor_id="executor\x00")

    # Assert
    with pytest.raises(WorkflowRunNotFoundError):
        store.get(_RUN)


@pytest.mark.parametrize(
    "read",
    [
        lambda store: store.get(_RUN),
        lambda store: store.list_steps(_RUN),
        lambda store: store.mark_running(_RUN),
        lambda store: store.record_steps(_RUN, [_build_running("load")]),
        lambda store: store.record_outcome(_RUN, "executor-1", WorkflowRunStatus.SUCCEEDED),
    ],
    ids=["get", "list_steps", "mark_running", "record_steps", "record_outcome"],
)
def test_a_run_that_nobody_created_is_not_found(
    store: WorkflowRunStore, read: Callable[[WorkflowRunStore], object]
) -> None:
    with pytest.raises(WorkflowRunNotFoundError):
        read(store)


def test_a_started_run_reads_running_from_when_it_first_started(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.mark_running(_RUN)
    first = store.get(_RUN).started_at

    # Act
    status = store.mark_running(_RUN)

    # Assert
    run = store.get(_RUN)
    assert (status, run.status) == (WorkflowRunStatus.RUNNING, WorkflowRunStatus.RUNNING)
    assert first is not None and run.started_at == first


def test_a_late_start_does_not_reopen_an_ended_run(store: WorkflowRunStore) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.record_outcome(_RUN, "executor-1", WorkflowRunStatus.NOT_CONVERGED)

    # Act
    status = store.mark_running(_RUN)

    # Assert
    assert status is WorkflowRunStatus.NOT_CONVERGED
    assert store.get(_RUN).status is WorkflowRunStatus.NOT_CONVERGED


def test_an_ended_run_reads_its_status_and_when_it_ended(store: WorkflowRunStore) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.mark_running(_RUN)

    # Act
    result = store.record_outcome(_RUN, "executor-1", WorkflowRunStatus.NOT_CONVERGED)

    # Assert
    run = store.get(_RUN)
    assert result is RecordResult.APPLIED
    assert run.status is WorkflowRunStatus.NOT_CONVERGED
    assert run.finished_at is not None


def test_a_stopped_run_reads_stopped_with_its_note_and_when_it_ended(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.mark_running(_RUN)

    # Act
    result = store.record_outcome(
        _RUN, "executor-1", WorkflowRunStatus.STOPPED, note="after 'years/7'"
    )

    # Assert
    run = store.get(_RUN)
    assert result is RecordResult.APPLIED
    assert (run.status, run.note) == (WorkflowRunStatus.STOPPED, "after 'years/7'")
    assert run.finished_at is not None


@pytest.mark.parametrize("status", [WorkflowRunStatus.QUEUED, WorkflowRunStatus.RUNNING])
def test_a_status_that_is_not_an_end_is_refused_and_writes_nothing(
    store: WorkflowRunStore, status: WorkflowRunStatus
) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.mark_running(_RUN)

    # Act
    with pytest.raises(ValueError, match="not an end"):
        store.record_outcome(_RUN, "executor-1", status)

    # Assert
    run = store.get(_RUN)
    assert (run.status, run.finished_at) == (WorkflowRunStatus.RUNNING, None)


def test_a_run_that_ends_partially_succeeded_reads_back_as_an_end(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.mark_running(_RUN)

    # Act
    applied = store.record_outcome(
        _RUN, "executor-1", WorkflowRunStatus.PARTIALLY_SUCCEEDED, "1 of 4 branches failed"
    )

    # Assert
    read = store.get(_RUN)
    assert applied is RecordResult.APPLIED
    assert read.status is WorkflowRunStatus.PARTIALLY_SUCCEEDED
    assert read.status.is_terminal
    assert read.note == "1 of 4 branches failed"


@pytest.mark.parametrize(
    ("second", "expected"),
    [
        (WorkflowRunStatus.SUCCEEDED, RecordResult.DUPLICATE),
        (WorkflowRunStatus.FAILED, RecordResult.CONFLICT),
    ],
    ids=["same-status", "other-status"],
)
def test_a_recorded_end_is_never_replaced(
    store: WorkflowRunStore, second: WorkflowRunStatus, expected: RecordResult
) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.record_outcome(_RUN, "executor-1", WorkflowRunStatus.SUCCEEDED)
    first = store.get(_RUN)

    # Act
    result = store.record_outcome(_RUN, "executor-1", second)

    # Assert
    assert result is expected
    assert store.get(_RUN) == first


def test_an_end_whose_note_holds_the_nul_character_is_refused_and_writes_nothing(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")

    # Act
    with pytest.raises(NulCharacterError):
        store.record_outcome(_RUN, "executor-1", WorkflowRunStatus.FAILED, note="cannot\x00run")

    # Assert
    assert store.get(_RUN).status is WorkflowRunStatus.QUEUED


def test_the_steps_read_back_in_the_order_that_the_store_first_held_them(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.record_steps(_RUN, [_build_running("raise-loop"), _build_running("raise-loop/1/solve")])
    solved = _build_ended("raise-loop/1/solve", StepStatus.INFEASIBLE, detail="infeasible")
    raised = _build_ended("raise-loop/1/raise", StepStatus.SUCCEEDED)
    loop = _build_ended("raise-loop", StepStatus.NOT_CONVERGED)

    # Act
    store.record_steps(_RUN, [raised, solved, loop])

    # Assert
    assert store.list_steps(_RUN) == [loop, solved, raised]


def test_a_step_record_reads_back_with_every_field(store: WorkflowRunStore) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    failed = _build_ended(
        "raise-loop/3/solve",
        StepStatus.FAILED,
        error_type="SolveFailedError",
        error_message="the solve run 'r' failed as timed_out: limit",
    )
    infeasible = _build_ended("raise-loop/2/solve", StepStatus.INFEASIBLE, detail="infeasible")

    # Act
    store.record_steps(_RUN, [failed, infeasible])

    # Assert
    assert store.list_steps(_RUN) == [failed, infeasible]


def test_a_stopped_row_reads_back_stopped(store: WorkflowRunStore) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    stopped = _build_ended("years/7", StepStatus.STOPPED)

    # Act
    store.record_steps(_RUN, [stopped])

    # Assert
    assert store.list_steps(_RUN) == [stopped]


def test_a_reused_row_reads_back_with_the_run_whose_output_it_reads(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    reused = _build_ended("years/7", StepStatus.REUSED, item=2031, reused_from_run_id="run-0")

    # Act
    store.record_steps(_RUN, [reused])

    # Assert
    assert store.list_steps(_RUN) == [reused]


@pytest.mark.parametrize(
    "item",
    [
        pytest.param(2025, id="int"),
        pytest.param(0.5, id="float"),
        pytest.param("2025", id="text of a number"),
        pytest.param(True, id="bool"),
        pytest.param({"project": "Demo", "name": "short-of-supply"}, id="object"),
    ],
)
def test_the_row_of_a_pass_reads_back_with_its_item(store: WorkflowRunStore, item: object) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    running = _build_running("years/1").model_copy(update={"item": item})
    store.record_steps(_RUN, [running])
    ended = running.model_copy(update={"status": StepStatus.SUCCEEDED, "finished_at": _ENDED})

    # Act
    store.record_steps(_RUN, [ended])

    # Assert
    assert store.list_steps(_RUN) == [ended]


def test_a_running_step_is_replaced_and_keeps_when_it_first_started(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.record_steps(_RUN, [_build_running("solve")])
    replayed = _build_ended("solve", StepStatus.SUCCEEDED).model_copy(
        update={"started_at": _STARTED + timedelta(minutes=1)}
    )

    # Act
    store.record_steps(_RUN, [replayed])

    # Assert
    assert store.list_steps(_RUN) == [replayed.model_copy(update={"started_at": _STARTED})]


def test_a_running_pass_is_replaced_with_the_item_of_the_later_row(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.record_steps(_RUN, [_build_running("years/1").model_copy(update={"item": 2025})])
    replayed = _build_ended("years/1", StepStatus.SUCCEEDED, item=2026)

    # Act
    store.record_steps(_RUN, [replayed])

    # Assert
    assert store.list_steps(_RUN) == [replayed]


def test_a_not_started_step_is_replaced_and_takes_the_time_it_began(
    store: WorkflowRunStore,
) -> None:
    """A branch that waits for a slot holds a not started row before it begins, so the row of
    the branch must take the time it began, not the time the list was written."""
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.record_steps(_RUN, [_build_not_started("sweep/3")])
    began = _STARTED + timedelta(minutes=1)

    # Act
    store.record_steps(_RUN, [_build_running("sweep/3", began)])

    # Assert
    assert store.list_steps(_RUN) == [_build_running("sweep/3", began)]


def test_a_not_started_step_that_ends_without_running_reads_back_ended(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.record_steps(_RUN, [_build_not_started("sweep/3")])
    cancelled = _build_ended("sweep/3", StepStatus.CANCELLED)

    # Act
    store.record_steps(_RUN, [cancelled])

    # Assert
    assert store.list_steps(_RUN) == [cancelled]


def test_a_step_that_ended_is_never_replaced(store: WorkflowRunStore) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    ended = _build_ended("raise-loop/1/solve", StepStatus.INFEASIBLE, detail="infeasible")
    store.record_steps(_RUN, [ended])

    # Act
    store.record_steps(_RUN, [_build_running("raise-loop/1/solve", _ENDED)])

    # Assert
    assert store.list_steps(_RUN) == [ended]


def test_the_steps_of_one_run_are_not_the_steps_of_another(store: WorkflowRunStore) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.create("run-2", _REQUEST, executor_id="executor-1")
    store.record_steps(_RUN, [_build_running("load")])

    # Act
    store.record_steps("run-2", [_build_ended("load", StepStatus.SUCCEEDED)])

    # Assert
    assert store.list_steps(_RUN) == [_build_running("load")]
    assert store.list_steps("run-2") == [_build_ended("load", StepStatus.SUCCEEDED)]


def test_a_step_that_a_newer_vocabulary_wrote_is_left_out_of_the_listing(
    store: WorkflowRunStore, write_workflow_step_row: Callable[[dict[str, Any]], None]
) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.record_steps(_RUN, [_build_running("load")])
    write_workflow_step_row(
        {"run_id": _RUN, "step_key": "check", "status": "paused", "started_at": _STARTED}
    )

    # Act
    steps = store.list_steps(_RUN)

    # Assert
    assert steps == [_build_running("load")]


def test_a_batch_larger_than_one_statement_takes_is_recorded_in_order(
    store: WorkflowRunStore,
) -> None:
    """SQLite takes 32766 bound values in one statement, asyncpg 32767, and a step row binds
    10."""
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    steps = [_build_running(f"raise-loop/{number}/raise") for number in range(1, 5001)]

    # Act
    store.record_steps(_RUN, steps)

    # Assert
    assert store.list_steps(_RUN) == steps


def _create_in_project(store: WorkflowRunStore, run_id: str, project: str | None) -> None:
    request = _REQUEST.model_copy(update={"project": project, "workflow_name": "raise-gas"})
    store.create(run_id, request, executor_id="executor-1")


def _build_run_row(run_id: str, created_at: datetime) -> dict[str, Any]:
    return {
        "run_id": run_id,
        "project": "Demo",
        "code_hash": "hash",
        "values_json": "{}",
        "steps_json": "[]",
        "solve_params_json": "{}",
        "status": WorkflowRunStatus.QUEUED.value,
        "created_at": created_at,
    }


def _write_runs_in_order_of_creation(write_row: Callable[[dict[str, Any]], None]) -> None:
    for seconds, run_id in enumerate(_RUNS_IN_ORDER_OF_CREATION):
        write_row(_build_run_row(run_id, _STARTED + timedelta(seconds=seconds)))


def _write_runs_of_two_projects_and_a_run_of_none(
    write_row: Callable[[dict[str, Any]], None],
) -> None:
    write_row(_build_run_row("b", _STARTED))
    write_row({**_build_run_row("c", _STARTED + timedelta(seconds=1)), "project": None})
    write_row({**_build_run_row("a", _ENDED), "project": "Other"})


@pytest.mark.parametrize("arguments", _KEEPING_EVERY_RUN)
def test_a_list_with_no_project_holds_every_run_newest_first_and_a_run_that_names_none(
    store: WorkflowRunStore,
    write_workflow_run_row: Callable[[dict[str, Any]], None],
    arguments: tuple[WorkflowRunFilter, ...],
) -> None:
    # Arrange
    _write_runs_of_two_projects_and_a_run_of_none(write_workflow_run_row)

    # Act
    listed = store.list(*arguments)

    # Assert
    assert [run.run_id for run in listed] == ["a", "c", "b"]


@pytest.mark.parametrize("arguments", _KEEPING_EVERY_RUN)
def test_a_count_with_no_project_holds_every_run_and_a_run_that_names_none(
    store: WorkflowRunStore,
    write_workflow_run_row: Callable[[dict[str, Any]], None],
    arguments: tuple[WorkflowRunFilter, ...],
) -> None:
    # Arrange
    _write_runs_of_two_projects_and_a_run_of_none(write_workflow_run_row)

    # Act
    count = store.read_count(*arguments)

    # Assert
    assert count == 3


def test_the_runs_of_a_project_are_listed_newest_first_and_no_run_of_another_project(
    store: WorkflowRunStore, write_workflow_run_row: Callable[[dict[str, Any]], None]
) -> None:
    # Arrange
    _write_runs_in_order_of_creation(write_workflow_run_row)
    write_workflow_run_row({**_build_run_row("elsewhere", _ENDED), "project": "Other"})

    # Act
    listed = store.list(_DEMO)

    # Assert
    assert listed == [store.get(run_id) for run_id in ("a", "c", "b")]


def test_a_window_of_the_runs_of_a_project_skips_offset_and_holds_at_most_limit(
    store: WorkflowRunStore, write_workflow_run_row: Callable[[dict[str, Any]], None]
) -> None:
    # Arrange
    _write_runs_in_order_of_creation(write_workflow_run_row)

    # Act
    listed = store.list(_DEMO, offset=1, limit=1)

    # Assert
    assert [run.run_id for run in listed] == ["c"]


def test_a_run_that_a_newer_vocabulary_wrote_is_left_out_of_the_list_but_counted(
    store: WorkflowRunStore, write_workflow_run_row: Callable[[dict[str, Any]], None]
) -> None:
    # Arrange
    write_workflow_run_row(_build_run_row("readable", _STARTED))
    write_workflow_run_row({**_build_run_row("newer", _ENDED), "status": "paused"})

    # Act
    listed = store.list(_DEMO)

    # Assert
    assert [run.run_id for run in listed] == ["readable"]
    assert store.read_count(_DEMO) == 2


def test_the_count_of_the_runs_of_a_project_holds_every_window(store: WorkflowRunStore) -> None:
    # Arrange
    for run_id in ("first", "second", "third"):
        _create_in_project(store, run_id, "Demo")
    _create_in_project(store, "elsewhere", "Other")

    # Act
    count = store.read_count(_DEMO)

    # Assert
    assert count == 3


def test_a_run_that_names_no_project_is_left_out_by_a_filter_with_a_project(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    _create_in_project(store, "old", None)
    _create_in_project(store, "named", "Demo")
    project_filters = [_DEMO, WorkflowRunFilter(project="")]

    # Act
    listed = [
        run.run_id for project_filter in project_filters for run in store.list(project_filter)
    ]

    # Assert
    assert listed == ["named"]
    assert [store.read_count(project_filter) for project_filter in project_filters] == [1, 0]


def test_two_runs_created_at_one_time_take_one_order_on_every_page(
    store: WorkflowRunStore, write_workflow_run_row: Callable[[dict[str, Any]], None]
) -> None:
    # Arrange
    for run_id in ("a", "b"):
        write_workflow_run_row(_build_run_row(run_id, _STARTED))

    # Act
    pages = [store.list(_DEMO, offset=offset, limit=1) for offset in (0, 1)]

    # Assert
    assert [run.run_id for page in pages for run in page] == ["b", "a"]


_LATEST_IN_DEMO = WorkflowRunFilter(project="Demo", is_latest_of_each_workflow=True)


def _build_workflow_row(run_id: str, workflow_name: str | None, seconds: int) -> dict[str, Any]:
    created_at = _STARTED + timedelta(seconds=seconds)
    return {**_build_run_row(run_id, created_at), "workflow_name": workflow_name}


def test_the_latest_run_of_each_workflow_is_listed_newest_first_and_no_run_of_no_workflow(
    store: WorkflowRunStore, write_workflow_run_row: Callable[[dict[str, Any]], None]
) -> None:
    # Arrange
    write_workflow_run_row(_build_workflow_row("raise-1", "raise-gas", 0))
    write_workflow_run_row(_build_workflow_row("price-1", "price-check", 1))
    write_workflow_run_row(_build_workflow_row("raise-2", "raise-gas", 2))
    write_workflow_run_row(_build_workflow_row("unnamed", None, 3))

    # Act
    listed = store.list(_LATEST_IN_DEMO)

    # Assert
    assert [run.run_id for run in listed] == ["raise-2", "price-1"]
    assert store.read_count(_LATEST_IN_DEMO) == 2


def test_one_workflow_name_in_two_projects_is_two_workflows(
    store: WorkflowRunStore, write_workflow_run_row: Callable[[dict[str, Any]], None]
) -> None:
    # Arrange
    write_workflow_run_row(_build_workflow_row("demo", "raise-gas", 0))
    write_workflow_run_row({**_build_workflow_row("other", "raise-gas", 1), "project": "Other"})
    write_workflow_run_row({**_build_workflow_row("none", "raise-gas", 2), "project": None})

    # Act
    listed = store.list(WorkflowRunFilter(is_latest_of_each_workflow=True))

    # Assert
    assert [run.run_id for run in listed] == ["none", "other", "demo"]


def test_of_two_runs_of_a_workflow_created_at_one_time_the_one_listed_first_is_its_latest(
    store: WorkflowRunStore, write_workflow_run_row: Callable[[dict[str, Any]], None]
) -> None:
    # Arrange
    for run_id in ("a", "b"):
        write_workflow_run_row(_build_workflow_row(run_id, "raise-gas", 0))

    # Act
    listed = store.list(_LATEST_IN_DEMO)

    # Assert
    assert [run.run_id for run in listed] == [store.list(_DEMO)[0].run_id] == ["b"]


_STORED = _REQUEST.model_copy(
    update={"project": "Demo", "workflow_name": "raise-gas", "workflow_version_id": "c41d07"}
)


def _create_stored(store: WorkflowRunStore, run_id: str, **fields: object) -> None:
    store.create(run_id, _STORED.model_copy(update=fields), executor_id="executor-1")


def test_a_created_run_reads_back_the_workflow_version_it_runs(store: WorkflowRunStore) -> None:
    # Act
    _create_stored(store, _RUN)

    # Assert
    assert store.get(_RUN).request.workflow_version_id == "c41d07"


def test_a_second_live_run_of_one_stored_workflow_is_refused(store: WorkflowRunStore) -> None:
    # Arrange
    _create_stored(store, "first")

    # Act
    with pytest.raises(WorkflowRunInProgressError) as refused:
        _create_stored(store, "second")

    # Assert
    assert refused.value.run_id == "first"
    assert refused.value.key == WorkflowKey("Demo", "raise-gas")


def test_a_second_live_run_of_one_stored_workflow_writes_nothing(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    _create_stored(store, "first")

    # Act
    with pytest.raises(WorkflowRunInProgressError):
        _create_stored(store, "second")

    # Assert
    with pytest.raises(WorkflowRunNotFoundError):
        store.get("second")


def test_a_run_of_a_stored_workflow_is_refused_while_the_first_one_runs(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    _create_stored(store, "first")
    store.mark_running("first")

    # Act, Assert
    with pytest.raises(WorkflowRunInProgressError):
        _create_stored(store, "second")


@pytest.mark.parametrize(
    "status",
    [
        WorkflowRunStatus.SUCCEEDED,
        WorkflowRunStatus.FAILED,
        WorkflowRunStatus.CANCELLED,
        WorkflowRunStatus.NOT_CONVERGED,
    ],
)
def test_a_run_frees_its_workflow_in_the_write_that_ends_it(
    store: WorkflowRunStore, status: WorkflowRunStatus
) -> None:
    # Arrange
    _create_stored(store, "first")
    store.record_outcome("first", "executor-1", status)

    # Act
    _create_stored(store, "second")

    # Assert
    assert store.get("second").status is WorkflowRunStatus.QUEUED


def test_a_live_run_of_another_workflow_of_the_project_is_not_refused(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    _create_stored(store, "first")

    # Act
    _create_stored(store, "second", workflow_name="price-check")

    # Assert
    assert store.get("second").status is WorkflowRunStatus.QUEUED


def test_a_live_run_of_the_same_workflow_name_in_another_project_is_not_refused(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    _create_stored(store, "first")

    # Act
    _create_stored(store, "second", project="Other")

    # Assert
    assert store.get("second").status is WorkflowRunStatus.QUEUED


def test_a_run_that_names_no_workflow_version_takes_no_guard(store: WorkflowRunStore) -> None:
    # Arrange
    _create_stored(store, "first", workflow_version_id=None)

    # Act
    _create_stored(store, "second", workflow_version_id=None)

    # Assert
    assert store.get("second").status is WorkflowRunStatus.QUEUED


def test_two_creates_at_one_time_for_one_stored_workflow_make_one_run(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    started = threading.Barrier(2)

    def create(run_id: str) -> str | None:
        started.wait()
        try:
            _create_stored(store, run_id)
        except WorkflowRunInProgressError:
            return None
        return run_id

    # Act
    with ThreadPoolExecutor(max_workers=2) as pool:
        created = [answer for answer in pool.map(create, ("first", "second")) if answer]

    # Assert
    assert len(created) == 1
    assert [run.run_id for run in store.list(_DEMO)] == created


_RAISE_GAS_IN_DEMO = WorkflowRunFilter(project="Demo", workflow_name="raise-gas")


def test_the_runs_of_one_workflow_are_listed_newest_first_and_no_run_of_another(
    store: WorkflowRunStore, write_workflow_run_row: Callable[[dict[str, Any]], None]
) -> None:
    # Arrange
    write_workflow_run_row(_build_workflow_row("raise-1", "raise-gas", 0))
    write_workflow_run_row({**_build_workflow_row("elsewhere", "raise-gas", 1), "project": "Other"})
    write_workflow_run_row(_build_workflow_row("price-1", "price-check", 2))
    write_workflow_run_row(_build_workflow_row("raise-2", "raise-gas", 3))
    write_workflow_run_row(_build_workflow_row("unnamed", None, 4))

    # Act
    listed = store.list(_RAISE_GAS_IN_DEMO)

    # Assert
    assert [run.run_id for run in listed] == ["raise-2", "raise-1"]


def test_the_count_of_the_runs_of_one_workflow_holds_every_window(
    store: WorkflowRunStore, write_workflow_run_row: Callable[[dict[str, Any]], None]
) -> None:
    # Arrange
    write_workflow_run_row(_build_workflow_row("raise-1", "raise-gas", 0))
    write_workflow_run_row(_build_workflow_row("raise-2", "raise-gas", 1))
    write_workflow_run_row(_build_workflow_row("price-1", "price-check", 2))

    # Act
    count = store.read_count(_RAISE_GAS_IN_DEMO)

    # Assert
    assert count == 2
    assert [run.run_id for run in store.list(_RAISE_GAS_IN_DEMO, offset=1, limit=1)] == ["raise-1"]


def test_a_second_run_with_one_id_is_refused_though_the_workflow_has_a_live_run(
    store: WorkflowRunStore,
) -> None:
    """The run id is the first thing checked: the store's contract names that refusal, and
    the live-run guard must not take it over."""
    # Arrange
    _create_stored(store, _RUN)

    # Act, Assert
    with pytest.raises(WorkflowRunAlreadyExistsError):
        _create_stored(store, _RUN)


def test_a_run_that_names_a_version_without_a_project_is_refused(store: WorkflowRunStore) -> None:
    """The guard's index is on (project, workflow_name), and a unique index treats a NULL as
    distinct, so such a row could never be guarded."""
    with pytest.raises(ValidationError):
        WorkflowRunRequest(workflow_version_id="c41d07", code_hash=_REQUEST.code_hash, values={})


def test_a_run_that_names_a_version_without_a_workflow_name_is_refused(
    store: WorkflowRunStore,
) -> None:
    with pytest.raises(ValidationError):
        WorkflowRunRequest(
            project="Demo",
            workflow_version_id="c41d07",
            code_hash=_REQUEST.code_hash,
            values={},
        )


def test_a_run_that_names_no_version_needs_neither_a_project_nor_a_workflow_name() -> None:
    """A notebook's ``Workflow.run`` of a builder no project stores names neither."""
    request = WorkflowRunRequest(code_hash=_REQUEST.code_hash, values={})

    assert (request.project, request.workflow_name, request.workflow_version_id) == (
        None,
        None,
        None,
    )


_KEY = "0b7e2f4a-run-1"


def test_a_run_created_under_a_key_is_answered_again_by_a_retry(store: WorkflowRunStore) -> None:
    # Arrange
    created = store.create(_RUN, _REQUEST, executor_id="executor-1", idempotency_key=_KEY)

    # Act
    retried = store.create("another", _REQUEST, executor_id="executor-2", idempotency_key=_KEY)

    # Assert
    assert retried == created
    assert [run.run_id for run in store.list()] == [_RUN]


def test_a_retry_under_a_key_answers_the_first_run_however_it_ended(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1", idempotency_key=_KEY)
    store.record_outcome(_RUN, "executor-1", WorkflowRunStatus.FAILED)

    # Act
    retried = store.create("another", _REQUEST, executor_id="executor-1", idempotency_key=_KEY)

    # Assert
    assert (retried.run_id, retried.status) == (_RUN, WorkflowRunStatus.FAILED)


def test_a_key_used_for_another_request_is_refused(store: WorkflowRunStore) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1", idempotency_key=_KEY)

    # Act, Assert
    with pytest.raises(IdempotencyConflictError):
        store.create(
            "another",
            _REQUEST.model_copy(update={"code_hash": "other"}),
            executor_id="executor-1",
            idempotency_key=_KEY,
        )


def test_a_retry_whose_value_is_1_does_not_match_a_run_created_with_true(
    store: WorkflowRunStore,
) -> None:
    """Python compares ``True`` equal to ``1``, so comparing the requests themselves would
    answer the boolean run for a numeric retry. The stored JSON keeps the two apart."""
    # Arrange
    store.create(
        _RUN,
        _REQUEST.model_copy(update={"values": {"input": True}}),
        executor_id="executor-1",
        idempotency_key=_KEY,
    )

    # Act, Assert
    with pytest.raises(IdempotencyConflictError):
        store.create(
            "another",
            _REQUEST.model_copy(update={"values": {"input": 1}}),
            executor_id="executor-1",
            idempotency_key=_KEY,
        )


_LATEST_ONLY = RunRetention(kept_for=timedelta(days=30), keeps_earlier_runs=False)

_EVERY_RUN = RunRetention(kept_for=timedelta(days=30), keeps_earlier_runs=True)


def _create_ended(
    store: WorkflowRunStore,
    run_id: str,
    *,
    workflow_name: str | None = "raise-gas",
    project: str | None = "Demo",
    status: WorkflowRunStatus = WorkflowRunStatus.SUCCEEDED,
) -> datetime:
    """Answers the time the store stamped on the end, which the wall clock sets."""
    request = _REQUEST.model_copy(update={"project": project, "workflow_name": workflow_name})
    store.create(run_id, request, executor_id="executor-1")
    store.record_outcome(run_id, "executor-1", status)
    finished_at = store.get(run_id).finished_at
    assert finished_at is not None
    return finished_at


def test_an_ended_run_past_its_age_is_expired(store: WorkflowRunStore) -> None:
    ended = _create_ended(store, _RUN)

    assert store.list_expired_runs(_EVERY_RUN, ended + timedelta(days=30, seconds=1)) == [_RUN]


def test_an_ended_run_inside_its_age_is_kept(store: WorkflowRunStore) -> None:
    ended = _create_ended(store, _RUN)

    assert store.list_expired_runs(_EVERY_RUN, ended + timedelta(days=29)) == []


def test_a_run_at_exactly_its_age_is_expired(store: WorkflowRunStore) -> None:
    ended = _create_ended(store, _RUN)

    assert store.list_expired_runs(_EVERY_RUN, ended + timedelta(days=30)) == [_RUN]


@pytest.mark.parametrize("status", [WorkflowRunStatus.QUEUED, WorkflowRunStatus.RUNNING])
def test_a_live_run_is_never_expired_however_old(
    store: WorkflowRunStore, status: WorkflowRunStatus
) -> None:
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    if status is WorkflowRunStatus.RUNNING:
        store.mark_running(_RUN)

    assert store.list_expired_runs(_EVERY_RUN, datetime(2200, 1, 1, tzinfo=UTC)) == []


def test_the_free_plan_expires_an_earlier_run_of_one_workflow(store: WorkflowRunStore) -> None:
    _create_ended(store, "first")
    ended = _create_ended(store, "second")

    assert store.list_expired_runs(_LATEST_ONLY, ended + timedelta(seconds=1)) == ["first"]


def test_a_paid_plan_keeps_an_earlier_run_of_one_workflow(store: WorkflowRunStore) -> None:
    _create_ended(store, "first")
    ended = _create_ended(store, "second")

    assert store.list_expired_runs(_EVERY_RUN, ended + timedelta(seconds=1)) == []


def test_the_free_plan_keeps_the_earlier_run_while_the_later_run_is_live(
    store: WorkflowRunStore,
) -> None:
    ended = _create_ended(store, "first")
    live = _REQUEST.model_copy(update={"project": "Demo", "workflow_name": "raise-gas"})
    store.create("second", live, executor_id="e-1")
    store.mark_running("second")

    assert store.list_expired_runs(_LATEST_ONLY, ended + timedelta(seconds=1)) == []


def test_the_free_plan_lets_a_failed_later_run_expire_the_earlier_one(
    store: WorkflowRunStore,
) -> None:
    _create_ended(store, "first")
    ended = _create_ended(store, "second", status=WorkflowRunStatus.FAILED)

    assert store.list_expired_runs(_LATEST_ONLY, ended + timedelta(seconds=1)) == ["first"]


def test_the_free_plan_keeps_a_run_that_names_no_workflow(store: WorkflowRunStore) -> None:
    _create_ended(store, "first", workflow_name=None)
    ended = _create_ended(store, "second", workflow_name=None)

    assert store.list_expired_runs(_LATEST_ONLY, ended + timedelta(seconds=1)) == []


def test_one_workflow_name_in_two_projects_expires_neither_run(store: WorkflowRunStore) -> None:
    _create_ended(store, "here", project="Demo")
    ended = _create_ended(store, "there", project="Other")

    assert store.list_expired_runs(_LATEST_ONLY, ended + timedelta(seconds=1)) == []


def test_the_expired_runs_are_answered_oldest_first(store: WorkflowRunStore) -> None:
    for run_id in ("b", "c", "a"):
        _create_ended(store, run_id, workflow_name=run_id)
    ended = store.get("a").finished_at
    assert ended is not None

    expired = store.list_expired_runs(_EVERY_RUN, ended + timedelta(days=31))

    assert expired == ["b", "c", "a"]


def test_a_deleted_run_is_gone(store: WorkflowRunStore) -> None:
    store.create(_RUN, _REQUEST, executor_id="executor-1")

    store.delete(_RUN)

    with pytest.raises(WorkflowRunNotFoundError):
        store.get(_RUN)


def test_an_idempotency_key_that_holds_the_nul_character_is_refused_and_writes_nothing(
    store: WorkflowRunStore,
) -> None:
    # Act, Assert
    with pytest.raises(NulCharacterError):
        store.create(_RUN, _REQUEST, executor_id="executor-1", idempotency_key="a\x00b")
    with pytest.raises(WorkflowRunNotFoundError):
        store.get(_RUN)


def test_a_key_used_for_a_run_that_stops_after_another_step_is_refused(
    store: WorkflowRunStore,
) -> None:
    """Two starts under one key can differ in where the run stops, so the comparison holds
    the stop as well as the values."""
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1", idempotency_key=_KEY)

    # Act, Assert
    with pytest.raises(IdempotencyConflictError):
        store.create(
            "another",
            _REQUEST.model_copy(update={"up_to_step_key": "load"}),
            executor_id="executor-1",
            idempotency_key=_KEY,
        )


def test_a_key_used_for_a_run_that_starts_from_an_earlier_run_is_refused(
    store: WorkflowRunStore,
) -> None:
    """A run from a step reuses another run's outputs, so a start that names one is not the
    request that a start of the whole workflow made."""
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1", idempotency_key=_KEY)

    # Act, Assert
    with pytest.raises(IdempotencyConflictError):
        store.create(
            "another",
            _REQUEST.model_copy(update={"from_run_id": "earlier", "from_step_key": "save"}),
            executor_id="executor-1",
            idempotency_key=_KEY,
        )


def test_a_run_created_under_no_key_is_never_answered_again(store: WorkflowRunStore) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")

    # Act
    store.create("another", _REQUEST, executor_id="executor-1")

    # Assert
    assert {run.run_id for run in store.list()} == {_RUN, "another"}


def test_two_creates_at_one_time_under_one_key_make_one_run(store: WorkflowRunStore) -> None:
    # Arrange
    started = threading.Barrier(2)

    def create(run_id: str) -> str:
        started.wait()
        return store.create(run_id, _REQUEST, executor_id="executor-1", idempotency_key=_KEY).run_id

    # Act
    with ThreadPoolExecutor(max_workers=2) as pool:
        answered = set(pool.map(create, ("first", "second")))

    # Assert
    assert len(answered) == 1
    assert [run.run_id for run in store.list()] == list(answered)


def test_a_retry_of_a_stored_workflow_run_answers_the_first_run_rather_than_the_guard(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    created = store.create(_RUN, _STORED, executor_id="executor-1", idempotency_key=_KEY)

    # Act
    retried = store.create("another", _STORED, executor_id="executor-1", idempotency_key=_KEY)

    # Assert
    assert retried == created


_NOW = 1_800_000_000.0

_TAKEOVER_SECONDS = 300.0

_SINCE = _NOW - _TAKEOVER_SECONDS


def _beat(store: ExecutorHeartbeatStore, executor_id: str, beat_at: float) -> None:
    store.record_beat(executor_id, beat_at)


def test_a_cancel_of_a_run_no_live_process_holds_ends_it_as_cancelled(
    store: WorkflowRunStore, heartbeat_store: ExecutorHeartbeatStore
) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    _beat(heartbeat_store, "executor-1", _SINCE - 1.0)

    # Act
    answer = store.record_cancel(_RUN, _SINCE)

    # Assert
    assert answer is RecordResult.APPLIED
    read = store.get(_RUN)
    assert (read.status, read.is_cancel_requested) == (WorkflowRunStatus.CANCELLED, True)
    assert read.finished_at is not None


def test_a_cancel_of_a_run_whose_executor_never_beat_ends_it_as_cancelled(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")

    # Act
    store.record_cancel(_RUN, _SINCE)

    # Assert
    assert store.get(_RUN).status is WorkflowRunStatus.CANCELLED


def test_a_cancel_of_an_unheld_run_ends_its_running_steps(
    store: WorkflowRunStore,
) -> None:
    """The run ends at once because no live process holds it, so no process is left to end
    the step; a reader would otherwise see a running step on an ended run."""
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.record_steps(_RUN, [_build_running("solve")])

    # Act
    store.record_cancel(_RUN, _SINCE)

    # Assert
    assert [step.status for step in store.list_steps(_RUN)] == [StepStatus.CANCELLED]


def test_a_cancel_of_an_unheld_run_frees_its_workflow(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    _create_stored(store, "first")
    store.record_cancel("first", _SINCE)

    # Act
    _create_stored(store, "second")

    # Assert
    assert store.get("second").status is WorkflowRunStatus.QUEUED


def test_a_cancel_of_a_run_that_nobody_created_is_not_found(store: WorkflowRunStore) -> None:
    with pytest.raises(WorkflowRunNotFoundError):
        store.record_cancel(_RUN, _SINCE)


_REPORT = '{"step_key": "table", "columns": ["cost_eur"], "rows": []}'


def test_a_report_reads_back_by_its_step_key(store: WorkflowRunStore) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")

    # Act
    store.record_report(_RUN, "table", _REPORT)

    # Assert
    found = store.find_report(_RUN, "table")
    assert found is not None
    assert (found.run_id, found.step_key, found.report_json) == (_RUN, "table", _REPORT)


def test_a_report_of_an_executor_that_lost_the_run_is_dropped(store: WorkflowRunStore) -> None:
    """An executor whose beat lapsed can still be running its collect step. The run belongs to
    the executor that took it over, and so does its report."""
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.record_report(_RUN, "table", _REPORT, held_by="executor-1")
    store.record_takeover(_RUN, "executor-1", "executor-2")
    stale = _REPORT.replace("cost_eur", "stale_eur")

    # Act
    store.record_report(_RUN, "table", stale, held_by="executor-1")

    # Assert
    found = store.find_report(_RUN, "table")
    assert found is not None and found.report_json == _REPORT


def test_a_report_of_the_executor_that_holds_the_run_is_written(store: WorkflowRunStore) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.record_takeover(_RUN, "executor-1", "executor-2")

    # Act
    store.record_report(_RUN, "table", _REPORT, held_by="executor-2")

    # Assert
    found = store.find_report(_RUN, "table")
    assert found is not None and found.report_json == _REPORT


def test_a_report_is_dropped_when_the_run_changes_hands_during_the_write(
    store: WorkflowRunStore, request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The ownership test travels inside the write, so a takeover that commits after the
    statement is built still drops the report of the executor that lost the run. A test that
    takes the run over beforehand cannot tell a guarded write from an unguarded one.

    It runs on SQLite alone because the PostgreSQL store refuses a call made from its own
    event loop, which is where the statement is built;
    ``test_each_dialect_tests_the_owner_inside_the_report_write`` covers that adapter.
    """
    # Arrange
    if "postgresql" in request.node.callspec.id:
        pytest.skip("the PostgreSQL store refuses a re-entrant call from its own event loop")
    from tz_ps_datawarehouse.adapters.outbound.sqlite import workflow_run_store as sqlite_store

    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.record_report(_RUN, "table", _REPORT, held_by="executor-1")
    stale = _REPORT.replace("cost_eur", "stale_eur")
    build_the_upsert = sqlite_store.STATEMENTS.build_report_upsert
    taken_over: list[RecordResult] = []

    def take_the_run_over_then_build(*args: Any, **kwargs: Any) -> Any:
        if not taken_over:
            taken_over.append(store.record_takeover(_RUN, "executor-1", "executor-2"))
        return build_the_upsert(*args, **kwargs)

    monkeypatch.setattr(
        sqlite_store.STATEMENTS, "build_report_upsert", take_the_run_over_then_build
    )

    # Act
    store.record_report(_RUN, "table", stale, held_by="executor-1")

    # Assert
    assert taken_over == [RecordResult.APPLIED]
    found = store.find_report(_RUN, "table")
    assert found is not None and found.report_json == _REPORT


def test_each_dialect_tests_the_owner_inside_the_report_write() -> None:
    """Neither adapter reads the run before the write, so neither has a window for a
    takeover to land in."""
    # Arrange
    from sqlalchemy.dialects import postgresql as postgresql_dialect
    from sqlalchemy.dialects import sqlite as sqlite_dialect
    from tz_ps_datawarehouse.adapters.outbound.postgresql import (
        workflow_run_store as postgresql_store,
    )
    from tz_ps_datawarehouse.adapters.outbound.sqlite import workflow_run_store as sqlite_store

    adapters = (
        (sqlite_store.STATEMENTS, sqlite_dialect.dialect()),
        (postgresql_store.STATEMENTS, postgresql_dialect.dialect()),  # type: ignore[no-untyped-call]
    )

    for statements, dialect in adapters:
        # Act
        guarded = str(
            statements.build_report_upsert(_RUN, "table", _REPORT, held_by="executor-1").compile(
                dialect=dialect
            )
        )
        unguarded = str(
            statements.build_report_upsert(_RUN, "table", _REPORT).compile(dialect=dialect)
        )

        # Assert
        assert "EXISTS" in guarded and "executor_id" in guarded
        assert "EXISTS" not in unguarded


def test_a_step_with_no_report_finds_none(store: WorkflowRunStore) -> None:
    store.create(_RUN, _REQUEST, executor_id="executor-1")

    assert store.find_report(_RUN, "table") is None


def test_a_recorded_report_is_replaced_by_the_next_one_for_that_step(
    store: WorkflowRunStore,
) -> None:
    """A replay of the collect step writes the same report again."""
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.record_report(_RUN, "table", _REPORT)
    again = _REPORT.replace("cost_eur", "solar_mw")

    # Act
    store.record_report(_RUN, "table", again)

    # Assert
    found = store.find_report(_RUN, "table")
    assert found is not None and found.report_json == again


def test_the_reports_of_one_run_read_back_in_the_order_of_their_step_keys(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.record_report(_RUN, "second", _REPORT)
    store.record_report(_RUN, "first", _REPORT)

    # Act
    reports = store.list_reports(_RUN)

    # Assert
    assert [report.step_key for report in reports] == ["first", "second"]


def test_the_reports_of_one_run_are_not_the_reports_of_another(store: WorkflowRunStore) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.create("run-2", _REQUEST, executor_id="executor-1")
    store.record_report(_RUN, "table", _REPORT)

    # Act / Assert
    assert store.find_report("run-2", "table") is None
    assert store.list_reports("run-2") == []


@pytest.mark.parametrize(
    "write",
    [
        lambda store: store.record_report("no-such-run", "table", _REPORT),
        lambda store: store.find_report("no-such-run", "table"),
        lambda store: store.list_reports("no-such-run"),
    ],
    ids=["record_report", "find_report", "list_reports"],
)
def test_a_report_of_a_run_that_nobody_created_is_refused(
    store: WorkflowRunStore, write: Callable[[WorkflowRunStore], object]
) -> None:
    with pytest.raises(WorkflowRunNotFoundError, match="no-such-run"):
        write(store)


def test_a_report_that_holds_the_nul_character_is_refused(store: WorkflowRunStore) -> None:
    store.create(_RUN, _REQUEST, executor_id="executor-1")

    with pytest.raises(NulCharacterError):
        store.record_report(_RUN, "table", _REPORT + "\x00")

    assert store.find_report(_RUN, "table") is None


def _end_run(store: WorkflowRunStore, run_id: str = _RUN) -> None:
    store.create(run_id, _REQUEST, executor_id="executor-1")
    store.record_outcome(run_id, "executor-1", WorkflowRunStatus.SUCCEEDED)


def test_the_end_of_a_run_is_the_first_use_of_its_outputs(store: WorkflowRunStore) -> None:
    _end_run(store)

    record = store.get(_RUN)

    assert record.outputs_used_at is not None
    assert record.outputs_deleted_at is None


def test_a_recorded_use_moves_the_time_of_the_last_use(store: WorkflowRunStore) -> None:
    _end_run(store)
    first = store.get(_RUN).outputs_used_at
    assert first is not None

    assert store.record_outputs_used(_RUN, first + timedelta(days=1)) is RecordResult.APPLIED

    assert store.get(_RUN).outputs_used_at == first + timedelta(days=1)


def test_a_run_whose_outputs_nobody_used_since_the_limit_is_listed(
    store: WorkflowRunStore,
) -> None:
    _end_run(store)
    used_at = store.get(_RUN).outputs_used_at
    assert used_at is not None

    listed = store.list_runs_with_unused_outputs(used_at + timedelta(seconds=1))

    assert [record.run_id for record in listed] == [_RUN]


def test_a_live_run_is_never_listed_as_unused_whatever_its_age(store: WorkflowRunStore) -> None:
    """A run can wait any time for a process with its step package, and a read of its
    preview while it waits must not make it a candidate."""
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.record_outputs_used(_RUN, _STARTED)

    listed = store.list_runs_with_unused_outputs(datetime(2099, 1, 1, tzinfo=UTC))

    assert listed == []


def test_a_run_whose_outputs_are_deleted_is_not_listed_again(store: WorkflowRunStore) -> None:
    _end_run(store)
    used_at = store.get(_RUN).outputs_used_at
    unused_since = datetime(2099, 1, 1, tzinfo=UTC)

    assert store.mark_outputs_deleted(_RUN, used_at) is RecordResult.APPLIED

    assert store.list_runs_with_unused_outputs(unused_since) == []
    assert store.get(_RUN).outputs_deleted_at is not None


def _start_from_a_step_of(store: WorkflowRunStore, reader: str, earlier: str) -> None:
    """The reader is created and nothing of it has run, as a run waiting in the queue is."""
    _end_run(store, earlier)
    store.create(reader, _REQUEST.model_copy(update={"from_run_id": earlier}), executor_id="e-1")


def _reuse_the_outputs_of(store: WorkflowRunStore, reader: str, earlier: str) -> None:
    """The reader has ended, and one of its steps reused an output of the earlier run. The
    reused row goes in before the end, because the store writes no step of a run that ended."""
    _end_run(store, earlier)
    store.create(reader, _REQUEST, executor_id="executor-1")
    store.record_steps(
        reader, [_build_ended("load", StepStatus.REUSED, reused_from_run_id=earlier)]
    )
    store.record_outcome(reader, "executor-1", WorkflowRunStatus.SUCCEEDED)


def test_a_run_whose_outputs_another_run_reads_is_not_listed(store: WorkflowRunStore) -> None:
    """A run from a step reads the outputs of the run it continues where they are, and its
    start moves no use of that run, so the clock alone would take them from it."""
    _reuse_the_outputs_of(store, reader=_RUN, earlier="run-0")

    listed = store.list_runs_with_unused_outputs(datetime(2099, 1, 1, tzinfo=UTC))

    assert [record.run_id for record in listed] == [_RUN]


def test_a_run_is_listed_again_once_the_run_that_reads_it_loses_its_own_outputs(
    store: WorkflowRunStore,
) -> None:
    """Each run of a chain of runs from a step holds the run below it until its own outputs
    go, so the chain goes from its newest run down."""
    _reuse_the_outputs_of(store, reader=_RUN, earlier="run-0")
    used_at = store.get(_RUN).outputs_used_at
    assert store.mark_outputs_deleted(_RUN, used_at) is RecordResult.APPLIED

    listed = store.list_runs_with_unused_outputs(datetime(2099, 1, 1, tzinfo=UTC))

    assert [record.run_id for record in listed] == ["run-0"]


def test_a_run_that_only_names_the_earlier_run_in_its_start_still_holds_it(
    store: WorkflowRunStore,
) -> None:
    """A run from a step writes no reused row until a step reuses an output, and it can wait
    in the queue for a long time first, so its start is what holds the earlier run."""
    _start_from_a_step_of(store, reader=_RUN, earlier="run-0")

    listed = store.list_runs_with_unused_outputs(datetime(2099, 1, 1, tzinfo=UTC))

    assert listed == []


def test_a_run_that_starts_from_a_step_after_the_listing_refuses_the_deletion(
    store: WorkflowRunStore,
) -> None:
    """The sweep marks after it lists, so a run from a step that starts in between must
    refuse the mark rather than lose the outputs that it reads."""
    _end_run(store, "run-0")
    used_at = store.get("run-0").outputs_used_at
    store.create(_RUN, _REQUEST.model_copy(update={"from_run_id": "run-0"}), executor_id="e-1")

    assert store.mark_outputs_deleted("run-0", used_at) is RecordResult.CONFLICT

    assert store.get("run-0").outputs_deleted_at is None


def test_a_use_the_sweep_did_not_read_refuses_the_deletion(store: WorkflowRunStore) -> None:
    """The read wins, or it raises; never half a run."""
    _end_run(store)
    read_by_the_sweep = store.get(_RUN).outputs_used_at
    assert read_by_the_sweep is not None
    store.record_outputs_used(_RUN, read_by_the_sweep + timedelta(days=1))

    assert store.mark_outputs_deleted(_RUN, read_by_the_sweep) is RecordResult.CONFLICT

    assert store.get(_RUN).outputs_deleted_at is None


def test_a_recorded_use_after_the_deletion_conflicts(store: WorkflowRunStore) -> None:
    _end_run(store)
    used_at = store.get(_RUN).outputs_used_at
    store.mark_outputs_deleted(_RUN, used_at)

    result = store.record_outputs_used(_RUN, datetime(2099, 1, 1, tzinfo=UTC))

    assert result is RecordResult.CONFLICT


def _build_save(step_key: str, name: str, run_id: str = _RUN) -> SavedStepOutput:
    return SavedStepOutput(
        workflow_run_id=run_id,
        step_key=step_key,
        project="Demo",
        workflow_name="grid-price-sweep",
        network=NetworkRef(project="Demo", name=name, version_id=VersionId("3f2c")),
        saved_at=_STARTED,
    )


def test_a_recorded_save_reads_back_with_its_run_its_step_and_its_version(
    store: WorkflowRunStore,
) -> None:
    _end_run(store)
    saved = _build_save("sweep/3/solve", "data-centre-160")

    store.record_saved_step_output(saved)

    assert store.list_saved_step_outputs(SavedStepOutputFilter(workflow_run_id=_RUN)) == [saved]


def test_one_save_written_twice_is_one_row(store: WorkflowRunStore) -> None:
    """A replay of the ``save`` step, or a second ``save_step_output`` of one output to one
    name, writes the row again."""
    _end_run(store)
    saved = _build_save("sweep/3/solve", "data-centre-160")
    store.record_saved_step_output(saved)

    store.record_saved_step_output(saved.model_copy(update={"saved_at": _ENDED}))

    assert store.list_saved_step_outputs() == [saved]


def test_a_save_of_a_run_that_nobody_created_is_refused(store: WorkflowRunStore) -> None:
    with pytest.raises(WorkflowRunNotFoundError):
        store.record_saved_step_output(_build_save("solve", "data-centre-160"))


def test_the_saves_of_one_workflow_leave_out_another_workflow(store: WorkflowRunStore) -> None:
    _end_run(store)
    mine = _build_save("sweep/3/solve", "data-centre-160")
    store.record_saved_step_output(mine)
    store.record_saved_step_output(
        mine.model_copy(update={"workflow_name": "another", "step_key": "solve"})
    )

    listed = store.list_saved_step_outputs(
        SavedStepOutputFilter(project="Demo", workflow_name="grid-price-sweep")
    )

    assert listed == [mine]


def test_a_deleted_run_leaves_no_step_behind(store: WorkflowRunStore) -> None:
    """A run created again under the id of a deleted run starts with no step."""
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.record_steps(_RUN, [_build_ended("load", StepStatus.SUCCEEDED)])

    # Act
    store.delete(_RUN)

    # Assert
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    assert store.list_steps(_RUN) == []


def test_deleting_a_run_leaves_another_run_and_its_steps(store: WorkflowRunStore) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.record_steps(_RUN, [_build_ended("load", StepStatus.SUCCEEDED)])
    store.create("kept", _REQUEST, executor_id="executor-1")
    store.record_steps("kept", [_build_ended("solve", StepStatus.SUCCEEDED)])

    # Act
    store.delete(_RUN)

    # Assert
    assert [step.step_key for step in store.list_steps("kept")] == ["solve"]


def test_deleting_a_run_nobody_created_raises(store: WorkflowRunStore) -> None:
    with pytest.raises(WorkflowRunNotFoundError):
        store.delete("nope")


def test_a_cutoff_in_another_zone_is_read_as_the_time_it_names(store: WorkflowRunStore) -> None:
    """The SQLite column is text, so a cutoff kept in its own zone would be compared
    character by character: ahead of UTC its digits read later than the instant it names,
    and a run one hour inside its age would go."""
    ended = _create_ended(store, _RUN)
    ahead_of_utc = timezone(timedelta(hours=14))
    one_hour_inside_its_age = (ended + _EVERY_RUN.kept_for - timedelta(hours=1)).astimezone(
        ahead_of_utc
    )

    assert store.list_expired_runs(_EVERY_RUN, one_hour_inside_its_age) == []


_KEY = "0b7e2f4a-run-1"


def test_a_retry_that_lists_its_keys_in_another_order_answers_the_first_run(
    store: WorkflowRunStore,
) -> None:
    """The comparison read the serialised JSON, which keeps the order a caller wrote its keys
    in, so a retry of the same request was refused for writing them in another order."""
    # Arrange
    first = store.create(
        _RUN,
        _REQUEST.model_copy(
            update={"solve_params": {"pypsa": {"solver_name": "highs", "threads": 4}}}
        ),
        executor_id="executor-1",
        idempotency_key=_KEY,
    )

    # Act
    retried = store.create(
        "another",
        _REQUEST.model_copy(
            update={"solve_params": {"pypsa": {"threads": 4, "solver_name": "highs"}}}
        ),
        executor_id="executor-1",
        idempotency_key=_KEY,
    )

    # Assert
    assert retried.run_id == first.run_id


def test_an_idempotency_key_the_index_cannot_hold_is_refused_and_writes_nothing(
    store: WorkflowRunStore,
) -> None:
    """A PostgreSQL btree index row holds 2704 bytes, so a longer key failed the write with a
    database error that the ``create`` contract does not name, while SQLite took it."""
    # Act, Assert
    with pytest.raises(IdempotencyKeyTooLongError):
        store.create(
            _RUN,
            _REQUEST,
            executor_id="executor-1",
            idempotency_key="k" * (IDEMPOTENCY_KEY_BYTES + 1),
        )
    with pytest.raises(WorkflowRunNotFoundError):
        store.get(_RUN)


def test_an_empty_idempotency_key_is_refused_and_writes_nothing(store: WorkflowRunStore) -> None:
    # Act, Assert
    with pytest.raises(EmptyIdempotencyKeyError):
        store.create(_RUN, _REQUEST, executor_id="executor-1", idempotency_key="")
    with pytest.raises(WorkflowRunNotFoundError):
        store.get(_RUN)


# Before any run of this suite, so the end of a cancelled run moves the last use forward.
_LONG_AGO = datetime(2020, 1, 1, tzinfo=UTC)


def test_a_cancel_of_a_run_a_live_process_holds_marks_it_and_leaves_it_running(
    store: WorkflowRunStore, heartbeat_store: ExecutorHeartbeatStore
) -> None:
    """The step too: the process that holds the run is the one that ends its steps, so a
    cancel that ended them would show a step as cancelled while it still runs."""
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.mark_running(_RUN)
    store.record_steps(_RUN, [_build_running("solve")])
    heartbeat_store.record_beat("executor-1", _NOW)

    # Act
    answer = store.record_cancel(_RUN, _SINCE)

    # Assert
    assert answer is RecordResult.APPLIED
    read = store.get(_RUN)
    assert (read.status, read.is_cancel_requested) == (WorkflowRunStatus.RUNNING, True)
    assert [step.status for step in store.list_steps(_RUN)] == [StepStatus.RUNNING]


def test_the_store_writes_no_step_of_a_run_that_ended(
    store: WorkflowRunStore,
) -> None:
    """A process that stalled past its beat writes its steps after a cancel ended its run.
    The cancel ends the steps the store holds, so a step added after it would be the one
    step left running, and no take-over of an ended run would end it."""
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.record_cancel(_RUN, _SINCE)

    # Act
    recorded = store.record_steps(_RUN, [_build_running("solve")])

    # Assert
    assert recorded is RecordResult.CONFLICT
    assert store.list_steps(_RUN) == []


def test_a_step_write_of_a_live_run_is_applied(store: WorkflowRunStore) -> None:
    """The engine reads this answer to learn that it may run the step."""
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")

    # Act
    recorded = store.record_steps(_RUN, [_build_running("solve")])

    # Assert
    assert recorded is RecordResult.APPLIED


def test_a_cancel_of_an_unheld_run_clears_the_note_it_waited_under(
    store: WorkflowRunStore,
) -> None:
    """A run that no process can run carries the note that it waits for one, which is the
    run this cancel ends. A reader of the cancelled run must not still read that it waits."""
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.record_note(_RUN, "executor-1", "waiting for a process with step package 'costs'")

    # Act
    store.record_cancel(_RUN, _SINCE)

    # Assert
    assert store.get(_RUN).note is None


def test_a_cancel_of_an_unheld_run_starts_the_cache_of_its_outputs(
    store: WorkflowRunStore,
) -> None:
    """The end of a run is the first use of its outputs, as it is when a held run ends.
    Without it, a run whose outputs were last read before the limit is swept at once."""
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.record_outputs_used(_RUN, _LONG_AGO)

    # Act
    store.record_cancel(_RUN, _SINCE)

    # Assert
    listed = store.list_runs_with_unused_outputs(_LONG_AGO + timedelta(seconds=1))
    assert [record.run_id for record in listed] == []


def test_a_cancel_of_a_run_that_has_ended_changes_nothing(store: WorkflowRunStore) -> None:
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    store.record_outcome(_RUN, "executor-1", WorkflowRunStatus.SUCCEEDED)

    # Act
    answer = store.record_cancel(_RUN, _SINCE)

    # Assert
    assert answer is RecordResult.CONFLICT
    read = store.get(_RUN)
    assert (read.status, read.is_cancel_requested) == (WorkflowRunStatus.SUCCEEDED, False)


def test_an_ended_run_with_no_recorded_use_is_listed_from_its_end(
    store: WorkflowRunStore, write_workflow_run_row: Callable[[dict[str, Any]], None]
) -> None:
    """A process of the previous release ends a run without a use, and the backfill reaches
    only the rows it had already written, so the end of the run counts as the last use."""
    # Arrange
    write_workflow_run_row(
        {
            **_build_run_row(_RUN, _STARTED),
            "status": WorkflowRunStatus.SUCCEEDED.value,
            "finished_at": _STARTED,
        }
    )

    # Act
    listed = store.list_runs_with_unused_outputs(_STARTED + timedelta(seconds=1))

    # Assert
    assert [record.run_id for record in listed] == [_RUN]


def test_a_limit_in_another_zone_lists_the_same_runs_as_the_limit_in_utc(
    store: WorkflowRunStore,
) -> None:
    """A text column compares as text, so a limit written with another offset must reach the
    store as the same instant in UTC."""
    _end_run(store)
    used_at = store.get(_RUN).outputs_used_at
    assert used_at is not None
    limit = used_at + timedelta(seconds=1)

    behind = timezone(timedelta(hours=-5))
    listed = store.list_runs_with_unused_outputs(limit.astimezone(behind))

    assert [record.run_id for record in listed] == [_RUN]


def test_a_use_that_arrives_out_of_order_leaves_the_later_use_stored(
    store: WorkflowRunStore,
) -> None:
    """Two reads can take their times in one order and write them in the other, and a sweep
    whose limit falls between the two would then delete outputs that the later read used."""
    _end_run(store)
    first = store.get(_RUN).outputs_used_at
    assert first is not None
    later = first + timedelta(hours=1)
    assert store.record_outputs_used(_RUN, later) is RecordResult.APPLIED

    assert store.record_outputs_used(_RUN, first) is RecordResult.APPLIED

    assert store.get(_RUN).outputs_used_at == later


def test_the_end_of_a_run_leaves_a_later_use_that_a_read_already_wrote(
    store: WorkflowRunStore,
) -> None:
    """A read can write its use between the moment the end's statement is built and the
    moment it runs, and the end must not take the last use back."""
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    later = datetime.now(UTC) + timedelta(hours=1)
    assert store.record_outputs_used(_RUN, later) is RecordResult.APPLIED

    store.record_outcome(_RUN, "executor-1", WorkflowRunStatus.SUCCEEDED)

    assert store.get(_RUN).outputs_used_at == later


def test_a_save_that_answers_another_version_moves_the_row_to_it(
    store: WorkflowRunStore,
) -> None:
    """The warehouse answers a new version for one output and one name after a delete and a
    second save, and on a NON_VERSIONED warehouse, and the list must answer the live one."""
    # Arrange
    _end_run(store)
    saved = _build_save("sweep/3/solve", "data-centre-160")
    store.record_saved_step_output(saved)
    again = saved.model_copy(
        update={
            "network": saved.network.model_copy(update={"version_id": VersionId("9d1b")}),
            "saved_at": _ENDED,
        }
    )

    # Act
    store.record_saved_step_output(again)

    # Assert
    assert store.list_saved_step_outputs() == [again]


def test_a_save_is_listed_only_under_the_project_of_its_own_run(
    store: WorkflowRunStore,
) -> None:
    """Two projects can run a workflow of one name, and each project's list answers its own
    saves alone."""
    # Arrange
    _end_run(store)
    _end_run(store, "run-elsewhere")
    here = _build_save("solve", "data-centre-160")
    elsewhere = _build_save("solve", "data-centre-160", run_id="run-elsewhere").model_copy(
        update={"project": "Other"}
    )
    store.record_saved_step_output(here)
    store.record_saved_step_output(elsewhere)

    # Act
    listed = [
        store.list_saved_step_outputs(
            SavedStepOutputFilter(project=project, workflow_name="grid-price-sweep")
        )
        for project in ("Demo", "Other")
    ]

    # Assert
    assert listed == [[here], [elsewhere]]


def test_a_span_keeps_the_saves_of_its_project_inside_its_window(
    store: WorkflowRunStore,
) -> None:
    """A project that took its name in a rename holds only the saves written after it: the
    earlier ones belong to whatever project held that name then."""
    # Arrange
    _end_run(store)
    early = _build_save("early", "data-centre-160")
    late = _build_save("late", "data-centre-180").model_copy(update={"saved_at": _ENDED})
    store.record_saved_step_output(early)
    store.record_saved_step_output(late)

    # Act
    listed = store.list_saved_step_outputs(
        SavedStepOutputFilter(spans=(SavedProjectSpan(project="Demo", saved_from=_ENDED),))
    )

    # Assert
    assert listed == [late]
