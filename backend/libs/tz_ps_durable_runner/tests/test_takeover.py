from __future__ import annotations

import threading
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import cast

import pytest
from dbos import DBOS
from tz_ps_datawarehouse import (
    ExecutorHeartbeatStore,
    StorageConfig,
    WarehouseKind,
    WorkflowRunStore,
    build_heartbeat_store,
    build_workflow_run_store,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_durable_runner import takeover
from tz_ps_durable_runner.takeover import OutputSweep, TakeOver
from tz_ps_models import RecordResult, WorkflowRunRecord, WorkflowRunRequest
from tz_ps_ports import WorkflowRuns

_THIS_PROCESS = "this-process"
_NOTEBOOK = "notebook"
_NOTEBOOK_RUN = "notebook-run"
_REQUEST = WorkflowRunRequest(code_hash="abc", values={})
_A_WEEK = 7 * 24 * 60 * 60.0

# An interval no cycle of a test reaches, so no test but the sweep's own sweeps.
_NO_SWEEP = OutputSweep(interval_seconds=_A_WEEK, step_output_seconds=_A_WEEK, swept_at=time.time())


class _Heartbeats:
    def record_beat(self, executor_id: str, at: float) -> None:
        pass

    def list_live_executor_ids(self, since: float) -> list[str]:
        return []

    def discard_beat(self, executor_id: str) -> None:
        pass

    def discard_beats_before(self, before: float) -> None:
        pass


class _RunStore:
    def __init__(self, owner: str) -> None:
        self.owner = owner

    def list_unowned_runs(self, since: float) -> list[WorkflowRunRecord]:
        return []

    def record_takeover(self, run_id: str, held_by: str | None, executor_id: str) -> RecordResult:
        if held_by != self.owner:
            return RecordResult.CONFLICT
        self.owner = executor_id
        return RecordResult.APPLIED


def _build_take_over(store: _RunStore, hand_offs: list[str]) -> TakeOver:
    def hand_off(run_id: str) -> bool:
        hand_offs.append(run_id)
        return True

    return TakeOver(
        executor_id=_THIS_PROCESS,
        heartbeats=cast(ExecutorHeartbeatStore, _Heartbeats()),
        workflow_run_store=cast(WorkflowRunStore, store),
        workflow_runs=None,
        takeover_seconds=1.0,
        submit_taken_over_run=hand_off,
        holds_run_workflow=lambda run_id: False,
        stranded_run_ids={"run-1"},
        output_sweep=OutputSweep(interval_seconds=3600.0, step_output_seconds=_A_WEEK),
    )


class _SweptRuns:
    """A ``WorkflowRuns`` that records the limit of each sweep."""

    def __init__(self) -> None:
        self.limits: list[datetime] = []

    def discard_unused_outputs(self, unused_since: datetime) -> list[str]:
        self.limits.append(unused_since)
        return []

    def run(self, run_id: str, recorder: object) -> None:
        raise AssertionError("no run is started by a sweep")

    def stop_runs(self, timeout_seconds: float) -> list[str]:
        return []

    def start_runs(self) -> None:
        return None

    def find_missing_step_package(self, run_id: str) -> str | None:
        return None


def _build_sweeping_take_over(swept: _SweptRuns, sweep: OutputSweep) -> TakeOver:
    return TakeOver(
        executor_id=_THIS_PROCESS,
        heartbeats=cast(ExecutorHeartbeatStore, _Heartbeats()),
        workflow_run_store=cast(WorkflowRunStore, _RunStore(_THIS_PROCESS)),
        workflow_runs=cast(WorkflowRuns, swept),
        takeover_seconds=1.0,
        submit_taken_over_run=lambda run_id: True,
        holds_run_workflow=lambda run_id: False,
        stranded_run_ids=set(),
        output_sweep=sweep,
    )


_A_SLOW_SWEEP = 3.0


class _BlockingSweptRuns(_SweptRuns):
    """A sweep that holds until the test releases it. The wait is bounded, so a cycle that
    sweeps in line fails the test instead of hanging it."""

    def __init__(self) -> None:
        super().__init__()
        self.started = threading.Event()
        self.release = threading.Event()

    def discard_unused_outputs(self, unused_since: datetime) -> list[str]:
        super().discard_unused_outputs(unused_since)
        self.started.set()
        self.release.wait(timeout=_A_SLOW_SWEEP)
        return []


def test_a_slow_sweep_does_not_hold_the_cycle_that_beats_the_heartbeat(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A cycle beats before it sweeps, so a sweep longer than takeover_seconds would let
    another process take over this one's running workflows."""
    monkeypatch.setattr(takeover, "_list_executors_with_pending_workflows", set)
    swept = _BlockingSweptRuns()
    sweep = OutputSweep(interval_seconds=0.0, step_output_seconds=_A_WEEK)
    take_over = _build_sweeping_take_over(swept, sweep)

    try:
        take_over.run_cycle()

        assert swept.started.wait(timeout=5.0) is True
        assert sweep.is_running() is True
    finally:
        swept.release.set()
        assert sweep.has_finished(timeout=5.0) is True


def test_a_cycle_starts_no_second_sweep_while_one_still_runs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(takeover, "_list_executors_with_pending_workflows", set)
    swept = _BlockingSweptRuns()
    sweep = OutputSweep(interval_seconds=0.0, step_output_seconds=_A_WEEK)
    take_over = _build_sweeping_take_over(swept, sweep)

    try:
        take_over.run_cycle()
        assert swept.started.wait(timeout=5.0) is True
        take_over.run_cycle()

        assert len(swept.limits) == 1
    finally:
        swept.release.set()
        assert sweep.has_finished(timeout=5.0) is True


def test_the_cycle_sweeps_unused_step_outputs_once_in_each_interval(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setattr(takeover, "_list_executors_with_pending_workflows", set)
    swept = _SweptRuns()
    sweep = OutputSweep(
        interval_seconds=3600.0, step_output_seconds=_A_WEEK, swept_at=time.time() - 3600.0
    )
    take_over = _build_sweeping_take_over(swept, sweep)

    # Act
    take_over.run_cycle()
    assert sweep.has_finished(timeout=5.0) is True
    take_over.run_cycle()
    assert sweep.has_finished(timeout=5.0) is True

    # Assert
    assert len(swept.limits) == 1
    assert datetime.now(UTC) - swept.limits[0] >= timedelta(seconds=_A_WEEK)


def test_the_first_cycle_after_a_launch_sweeps_no_outputs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A process that stops soon after launch must leave no run marked deleted with its
    objects still there, so the first sweep comes one interval after launch."""
    # Arrange
    monkeypatch.setattr(takeover, "_list_executors_with_pending_workflows", set)
    swept = _SweptRuns()
    sweep = OutputSweep(interval_seconds=3600.0, step_output_seconds=_A_WEEK)
    take_over = _build_sweeping_take_over(swept, sweep)

    # Act
    take_over.run_cycle()

    # Assert
    assert sweep.has_finished(timeout=5.0) is True
    assert swept.limits == []


def test_a_cycle_after_the_interval_sweeps_again(monkeypatch: pytest.MonkeyPatch) -> None:
    # Arrange
    monkeypatch.setattr(takeover, "_list_executors_with_pending_workflows", set)
    swept = _SweptRuns()
    sweep = OutputSweep(interval_seconds=0.0, step_output_seconds=_A_WEEK)
    take_over = _build_sweeping_take_over(swept, sweep)

    # Act
    take_over.run_cycle()
    assert sweep.has_finished(timeout=5.0) is True
    take_over.run_cycle()
    assert sweep.has_finished(timeout=5.0) is True

    # Assert
    assert len(swept.limits) == 2


@pytest.mark.parametrize(
    ("owner", "expected"), [(_THIS_PROCESS, ["run-1"]), ("another-process", [])]
)
def test_a_stranded_run_is_handed_off_again_only_while_this_process_owns_it(
    monkeypatch: pytest.MonkeyPatch, owner: str, expected: list[str]
) -> None:
    # Arrange
    monkeypatch.setattr(takeover, "_list_executors_with_pending_workflows", set)
    hand_offs: list[str] = []
    take_over = _build_take_over(_RunStore(owner), hand_offs)

    # Act
    take_over.run_cycle()

    # Assert
    assert hand_offs == expected
    assert take_over.stranded_run_ids == set()


_LATE = "late-process"


class _BeatsThatArriveLate(_Heartbeats):
    def __init__(self) -> None:
        self.live: set[str] = set()

    def list_live_executor_ids(self, since: float) -> list[str]:
        return sorted(self.live)


class _NotebookStartsBetweenTheReads:
    """Writes a notebook's first beat and its run as soon as the cycle has read the live
    executors, which is the moment a notebook that starts then reaches."""

    def __init__(self, heartbeats: ExecutorHeartbeatStore, store: WorkflowRunStore) -> None:
        self._heartbeats = heartbeats
        self._store = store

    def record_beat(self, executor_id: str, at: float) -> None:
        self._heartbeats.record_beat(executor_id, at)

    def list_live_executor_ids(self, since: float) -> list[str]:
        live = self._heartbeats.list_live_executor_ids(since)
        self._heartbeats.record_beat(_NOTEBOOK, time.time())
        self._store.create(_NOTEBOOK_RUN, _REQUEST, executor_id=_NOTEBOOK)
        return live

    def discard_beat(self, executor_id: str) -> None:
        self._heartbeats.discard_beat(executor_id)

    def discard_beats_before(self, before: float) -> None:
        self._heartbeats.discard_beats_before(before)


class _EveryStepPackage:
    def find_missing_step_package(self, run_id: str) -> str | None:
        return None


@pytest.fixture(params=["sqlite", "postgresql"])
def storage(request: pytest.FixtureRequest, tmp_path: Path) -> StorageConfig:
    if request.param == "sqlite":
        return StorageConfig(root_path=str(tmp_path))
    return StorageConfig(
        root_path=str(tmp_path),
        warehouse_kind=WarehouseKind.POSTGRESQL,
        warehouse_settings=PostgresqlSettings(url=request.getfixturevalue("postgresql_url")),
    )


def test_a_run_whose_executor_beat_after_the_live_read_is_not_taken_over(
    monkeypatch: pytest.MonkeyPatch, storage: StorageConfig
) -> None:
    # Arrange
    monkeypatch.setattr(takeover, "_list_executors_with_pending_workflows", set)
    store = build_workflow_run_store(storage)
    hand_offs: list[str] = []

    def hand_off(run_id: str) -> bool:
        hand_offs.append(run_id)
        return True

    take_over = TakeOver(
        executor_id=_THIS_PROCESS,
        heartbeats=cast(
            ExecutorHeartbeatStore,
            _NotebookStartsBetweenTheReads(build_heartbeat_store(storage), store),
        ),
        workflow_run_store=store,
        workflow_runs=cast(WorkflowRuns, _EveryStepPackage()),
        takeover_seconds=300.0,
        submit_taken_over_run=hand_off,
        holds_run_workflow=lambda run_id: False,
        stranded_run_ids=set(),
        output_sweep=_NO_SWEEP,
    )

    # Act
    take_over.run_cycle()

    # Assert
    assert store.get(_NOTEBOOK_RUN).executor_id == _NOTEBOOK
    assert hand_offs == []


def _build_late_take_over(heartbeats: _BeatsThatArriveLate, store: _RunStore) -> TakeOver:
    return TakeOver(
        executor_id=_THIS_PROCESS,
        heartbeats=cast(ExecutorHeartbeatStore, heartbeats),
        workflow_run_store=cast(WorkflowRunStore, store),
        workflow_runs=cast(WorkflowRuns, _EveryStepPackage()),
        takeover_seconds=1.0,
        submit_taken_over_run=lambda run_id: True,
        holds_run_workflow=lambda run_id: False,
        stranded_run_ids=set(),
        output_sweep=_NO_SWEEP,
    )


def test_a_workflow_whose_executor_beat_after_the_first_beat_read_is_not_recovered(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    heartbeats = _BeatsThatArriveLate()

    def list_pending_after_a_beat() -> set[str]:
        heartbeats.live.add(_LATE)
        return {_LATE}

    monkeypatch.setattr(
        takeover, "_list_executors_with_pending_workflows", list_pending_after_a_beat
    )
    recovered: list[list[str]] = []
    monkeypatch.setattr(DBOS, "_recover_pending_workflows", recovered.append)

    # Act
    _build_late_take_over(heartbeats, _RunStore(_LATE)).run_cycle()

    # Assert
    assert recovered == []
