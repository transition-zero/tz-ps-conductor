"""The take-over of a workflow run: which runs a live process may take, and the guarded write
that gives each run to one process alone."""

from __future__ import annotations

import pytest
from tz_ps_datawarehouse import (
    ExecutorHeartbeatStore,
    WorkflowRunStore,
)
from tz_ps_models import (
    NulCharacterError,
    RecordResult,
    RequiredStep,
    WorkflowRunRequest,
    WorkflowRunStatus,
)

_STEP = RequiredStep(name="costs.set_fuel_cost", version=2, module="costs.steps", package="costs")

_REQUEST = WorkflowRunRequest(code_hash="abc", values={"step_mw": 20.0}, steps=(_STEP,))

_NOW = 1_800_000_000.0


@pytest.fixture
def store(workflow_run_store: WorkflowRunStore) -> WorkflowRunStore:
    return workflow_run_store


@pytest.fixture
def heartbeats(heartbeat_store: ExecutorHeartbeatStore) -> ExecutorHeartbeatStore:
    return heartbeat_store


def test_a_run_keeps_its_executor_and_the_version_of_each_step(store: WorkflowRunStore) -> None:
    store.create("run-1", _REQUEST, executor_id="alive")

    record = store.get("run-1")

    assert (record.executor_id, record.request.steps) == ("alive", (_STEP,))


def test_the_unowned_runs_are_the_live_runs_of_each_executor_that_is_not_live(
    store: WorkflowRunStore, heartbeats: ExecutorHeartbeatStore
) -> None:
    # Arrange
    heartbeats.record_beat("alive", 100.0)
    heartbeats.record_beat("dead", 10.0)
    store.create("of-the-live", _REQUEST, executor_id="alive")
    store.create("queued-of-the-dead", _REQUEST, executor_id="dead")
    store.create("running-of-the-dead", _REQUEST, executor_id="dead")
    store.mark_running("running-of-the-dead")
    store.create("ended-of-the-dead", _REQUEST, executor_id="dead")
    store.record_outcome("ended-of-the-dead", "dead", WorkflowRunStatus.FAILED)

    # Act
    unowned = store.list_unowned_runs(since=50.0)

    # Assert
    assert [run.run_id for run in unowned] == ["queued-of-the-dead", "running-of-the-dead"]


def test_one_take_over_of_a_run_wins_and_clears_its_note(store: WorkflowRunStore) -> None:
    # Arrange
    store.create("run-1", _REQUEST, executor_id="dead")
    store.record_note("run-1", "dead", "waiting for a process with step package 'costs'")

    # Act
    first = store.record_takeover("run-1", "dead", "first")
    second = store.record_takeover("run-1", "dead", "second")

    # Assert
    assert (first, second) == (RecordResult.APPLIED, RecordResult.CONFLICT)
    record = store.get("run-1")
    assert (record.executor_id, record.note) == ("first", None)


def test_a_note_from_a_process_that_read_an_old_owner_is_refused(store: WorkflowRunStore) -> None:
    # Arrange
    store.create("run-1", _REQUEST, executor_id="dead")
    store.record_takeover("run-1", "dead", "alive")

    # Act
    noted = store.record_note("run-1", "dead", "waiting for a process with step package 'costs'")

    # Assert
    assert noted is RecordResult.CONFLICT
    assert str(store.get("run-1").state) == "queued"


def test_an_end_from_a_process_that_another_took_the_run_from_is_refused(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    store.create("run-1", _REQUEST, executor_id="dead")
    store.record_takeover("run-1", "dead", "alive")

    # Act
    stale = store.record_outcome("run-1", "dead", WorkflowRunStatus.FAILED)
    current = store.record_outcome("run-1", "alive", WorkflowRunStatus.SUCCEEDED)

    # Assert
    assert (stale, current) == (RecordResult.CONFLICT, RecordResult.APPLIED)
    assert store.get("run-1").status is WorkflowRunStatus.SUCCEEDED


def test_a_note_that_holds_the_nul_character_is_refused_and_writes_nothing(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    store.create("run-1", _REQUEST, executor_id="alive")

    # Act
    with pytest.raises(NulCharacterError):
        store.record_note("run-1", "alive", "waiting\x00")

    # Assert
    assert store.get("run-1").note is None


def test_a_take_over_by_an_executor_id_that_holds_the_nul_character_is_refused(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    store.create("run-1", _REQUEST, executor_id="dead")

    # Act
    with pytest.raises(NulCharacterError):
        store.record_takeover("run-1", "dead", "alive\x00")

    # Assert
    assert store.get("run-1").executor_id == "dead"


def test_a_beat_of_an_executor_id_that_holds_the_nul_character_is_refused(
    heartbeats: ExecutorHeartbeatStore,
) -> None:
    # Act
    with pytest.raises(NulCharacterError):
        heartbeats.record_beat("alive\x00", 400.0)

    # Assert
    assert heartbeats.list_live_executor_ids(since=0.0) == []


def test_a_run_that_has_ended_is_not_taken_over_and_keeps_its_note(
    store: WorkflowRunStore,
) -> None:
    # Arrange
    store.create("run-1", _REQUEST, executor_id="dead")
    store.record_outcome(
        "run-1", "dead", WorkflowRunStatus.FAILED, note="the stored code cannot run"
    )

    # Act
    taken = store.record_takeover("run-1", "dead", "alive")
    noted = store.record_note("run-1", "dead", "waiting")

    # Assert
    assert (taken, noted) == (RecordResult.CONFLICT, RecordResult.CONFLICT)
    record = store.get("run-1")
    assert (record.executor_id, record.note) == ("dead", "the stored code cannot run")


def test_a_live_executor_is_one_whose_last_beat_is_recent(
    heartbeats: ExecutorHeartbeatStore,
) -> None:
    # Arrange
    heartbeats.record_beat("stale", 100.0)
    heartbeats.record_beat("fresh", 100.0)
    heartbeats.record_beat("fresh", 400.0)

    # Act
    live = heartbeats.list_live_executor_ids(since=300.0)

    # Assert
    assert live == ["fresh"]


def test_the_beats_before_a_time_are_discarded(heartbeats: ExecutorHeartbeatStore) -> None:
    heartbeats.record_beat("stale", 100.0)
    heartbeats.record_beat("fresh", 400.0)

    heartbeats.discard_beats_before(300.0)

    assert heartbeats.list_live_executor_ids(since=0.0) == ["fresh"]


def test_a_cancel_request_marks_a_live_run_and_leaves_an_ended_one(
    store: WorkflowRunStore, heartbeats: ExecutorHeartbeatStore
) -> None:
    # Arrange
    store.create("live", _REQUEST, executor_id="alive")
    store.create("ended", _REQUEST, executor_id="alive")
    store.record_outcome("ended", "alive", WorkflowRunStatus.SUCCEEDED)
    # The process holds the run, so the cancel marks it rather than ending it here.
    heartbeats.record_beat("alive", _NOW)

    # Act
    results = (store.record_cancel("live", _NOW - 1.0), store.record_cancel("ended", _NOW - 1.0))

    # Assert
    assert results == (RecordResult.APPLIED, RecordResult.CONFLICT)
    assert (store.get("live").is_cancel_requested, store.get("ended").is_cancel_requested) == (
        True,
        False,
    )
    assert str(store.get("live").state) == "queued, cancel requested"


def test_a_discarded_beat_leaves_its_executor_out_of_the_live_ones(
    heartbeats: ExecutorHeartbeatStore,
) -> None:
    # Arrange
    heartbeats.record_beat("stopping", _NOW)
    heartbeats.record_beat("running", _NOW)

    # Act
    heartbeats.discard_beat("stopping")

    # Assert
    assert heartbeats.list_live_executor_ids(since=0.0) == ["running"]


def test_a_second_discard_of_one_beat_is_not_an_error(
    heartbeats: ExecutorHeartbeatStore,
) -> None:
    heartbeats.record_beat("stopping", _NOW)

    heartbeats.discard_beat("stopping")
    heartbeats.discard_beat("stopping")

    assert heartbeats.list_live_executor_ids(since=0.0) == []


def test_a_discard_of_a_beat_that_was_never_written_is_not_an_error(
    heartbeats: ExecutorHeartbeatStore,
) -> None:
    heartbeats.discard_beat("never-started")

    assert heartbeats.list_live_executor_ids(since=0.0) == []


def test_a_cancel_after_a_discarded_beat_ends_the_run(
    store: WorkflowRunStore, heartbeats: ExecutorHeartbeatStore
) -> None:
    """A clean stop discards its beat, so a cancel does not wait out the take-over limit."""
    # Arrange
    store.create("live", _REQUEST, executor_id="stopping")
    heartbeats.record_beat("stopping", _NOW)
    heartbeats.discard_beat("stopping")

    # Act
    store.record_cancel("live", since=0.0)

    # Assert
    assert store.get("live").status is WorkflowRunStatus.CANCELLED
