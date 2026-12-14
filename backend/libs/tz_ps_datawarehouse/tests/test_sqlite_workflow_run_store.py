"""SqliteWorkflowRunStore specifics that the portable contract suite cannot reach.

The portable behaviour lives in test_workflow_run_store.py.
"""

from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor, wait
from datetime import UTC, datetime
from pathlib import Path

import pytest
from tz_ps_datawarehouse import (
    StorageConfig,
    WorkflowRunStore,
    build_workflow_run_store,
)
from tz_ps_datawarehouse.adapters.outbound._workflow_run_records import find_refused_create
from tz_ps_datawarehouse.adapters.outbound.sqlite import workflow_run_store as adapter
from tz_ps_models import StepRecord, StepStatus, WorkflowRunRequest, WorkflowRunStatus

_EXECUTOR = "executor-1"
_SECONDS = 30.0
# Long enough to show that the cancel waits, and short enough to keep the test quick.
_BLOCKED_SECONDS = 1.0
_SINCE = 1000.0

_REQUEST = WorkflowRunRequest(
    code_hash="abc",
    values={"step_mw": 20.0},
    steps=(),
    project="Demo",
    workflow_name="raise-gas",
    workflow_version_id="c41d07",
    workflow_first_version_id="a07e11",
)


@pytest.fixture
def store(tmp_path: Path) -> WorkflowRunStore:
    return build_workflow_run_store(StorageConfig(root_path=str(tmp_path)))


def test_a_run_whose_blocker_ends_mid_refusal_is_created(
    store: WorkflowRunStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The store read what refused the insert, and the blocker had ended by then, so it
    answered the database's own error, which the ``create`` contract does not name. The
    PostgreSQL store reads the refusal the same way, and its loop thread puts this race out
    of a test's reach.
    """
    # Arrange
    store.create("first", _REQUEST, executor_id=_EXECUTOR)
    is_ended = False

    def end_the_blocker_then_find(*arguments: object, **keywords: object) -> Exception | None:
        """The first read lands after the blocker ends, so it finds nothing refusing."""
        nonlocal is_ended
        if not is_ended:
            is_ended = True
            store.record_outcome("first", _EXECUTOR, WorkflowRunStatus.SUCCEEDED)
            return None
        return find_refused_create(*arguments, **keywords)  # type: ignore[arg-type]

    monkeypatch.setattr(adapter, "find_refused_create", end_the_blocker_then_find)

    # Act
    store.create("second", _REQUEST, executor_id=_EXECUTOR)

    # Assert
    assert is_ended, "the insert was never refused, so the race never happened"
    assert store.get("second").status is WorkflowRunStatus.QUEUED


def test_a_cancel_waits_for_a_step_write_that_read_the_run_as_live(
    store: WorkflowRunStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    """pysqlite emits BEGIN for DML only, so without the write lock the read of the run's
    status runs unlocked, and a cancel ends the run between that read and the insert. The
    step then lands running on an ended run, which no take-over ends."""
    # Arrange
    store.create("first", _REQUEST, executor_id=_EXECUTOR)
    entered, release = threading.Event(), threading.Event()
    read_the_run = adapter._get_run

    def hold_the_write_after_the_read(*arguments: object, **keywords: object) -> object:
        """Holds the first read alone: the cancel reads the run too, where it conflicts."""
        run = read_the_run(*arguments, **keywords)  # type: ignore[arg-type]
        if not entered.is_set():
            entered.set()
            release.wait(timeout=_SECONDS)
        return run

    monkeypatch.setattr(adapter, "_get_run", hold_the_write_after_the_read)

    # Act
    with ThreadPoolExecutor(max_workers=2) as pool:
        writing = pool.submit(store.record_steps, "first", [_build_running("solve")])
        assert entered.wait(timeout=_SECONDS)
        cancelling = pool.submit(store.record_cancel, "first", _SINCE)
        is_held = not wait([cancelling], timeout=_BLOCKED_SECONDS).done
        release.set()
        writing.result(timeout=_SECONDS)
        cancelling.result(timeout=_SECONDS)

    # Assert
    assert is_held, "the cancel ended the run while the step write held the database"
    assert [step.status for step in store.list_steps("first")] == [StepStatus.CANCELLED]


def _build_running(step_key: str) -> StepRecord:
    return StepRecord(
        step_key=step_key,
        status=StepStatus.RUNNING,
        started_at=datetime(2026, 1, 1, tzinfo=UTC),
    )
