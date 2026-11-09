from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from tz_ps_datawarehouse import (
    WorkflowRunAlreadyExistsError,
    WorkflowRunNotFoundError,
    WorkflowRunStore,
)
from tz_ps_models import (
    NulCharacterError,
    RecordResult,
    StepRecord,
    StepStatus,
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


@pytest.fixture
def store(workflow_run_store: WorkflowRunStore) -> WorkflowRunStore:
    return workflow_run_store


def _build_running(step_key: str, started_at: datetime = _STARTED) -> StepRecord:
    return StepRecord(step_key=step_key, status=StepStatus.RUNNING, started_at=started_at)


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
    8."""
    # Arrange
    store.create(_RUN, _REQUEST, executor_id="executor-1")
    steps = [_build_running(f"raise-loop/{number}/raise") for number in range(1, 5001)]

    # Act
    store.record_steps(_RUN, steps)

    # Assert
    assert store.list_steps(_RUN) == steps
