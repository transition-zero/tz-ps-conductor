from __future__ import annotations

from collections.abc import Collection
from typing import cast

import pytest
from dbos import DBOS
from tz_ps_datawarehouse import ExecutorHeartbeatStore, WorkflowRunStore
from tz_ps_durable_runner import takeover
from tz_ps_durable_runner.takeover import TakeOver
from tz_ps_models import RecordResult, WorkflowRunRecord
from tz_ps_ports import WorkflowRuns

_THIS_PROCESS = "this-process"


class _Heartbeats:
    def record_beat(self, executor_id: str, at: float) -> None:
        pass

    def list_live_executor_ids(self, since: float) -> list[str]:
        return []

    def discard_beats_before(self, before: float) -> None:
        pass


class _RunStore:
    def __init__(self, owner: str) -> None:
        self.owner = owner

    def list_unowned_runs(self, live_executor_ids: Collection[str]) -> list[WorkflowRunRecord]:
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
    )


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


class _RunStartedAfterTheFirstBeatRead(_RunStore):
    """The late executor beats and creates its run between the cycle's first read of the
    beats and its read of the runs."""

    def __init__(self, heartbeats: _BeatsThatArriveLate) -> None:
        super().__init__(_LATE)
        self.heartbeats = heartbeats

    def list_unowned_runs(self, live_executor_ids: Collection[str]) -> list[WorkflowRunRecord]:
        self.heartbeats.live.add(_LATE)
        run = WorkflowRunRecord.model_construct(run_id="run-2", executor_id=_LATE, note=None)
        return [] if _LATE in live_executor_ids else [run]


class _EveryStepPackage:
    def find_missing_step_package(self, run_id: str) -> str | None:
        return None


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
    )


def test_a_run_whose_executor_beat_after_the_first_beat_read_is_not_taken_over(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setattr(takeover, "_list_executors_with_pending_workflows", set)
    heartbeats = _BeatsThatArriveLate()
    store = _RunStartedAfterTheFirstBeatRead(heartbeats)

    # Act
    _build_late_take_over(heartbeats, store).run_cycle()

    # Assert
    assert store.owner == _LATE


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
