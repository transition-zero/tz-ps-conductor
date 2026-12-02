"""SqliteWorkflowRunStore specifics that the portable contract suite cannot reach.

The portable behaviour lives in test_workflow_run_store.py.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse import (
    StorageConfig,
    WorkflowRunStore,
    build_workflow_run_store,
)
from tz_ps_datawarehouse.adapters.outbound._workflow_run_records import find_refused_create
from tz_ps_datawarehouse.adapters.outbound.sqlite import workflow_run_store as adapter
from tz_ps_models import WorkflowRunRequest, WorkflowRunStatus

_EXECUTOR = "executor-1"

_REQUEST = WorkflowRunRequest(
    code_hash="abc",
    values={"step_mw": 20.0},
    steps=(),
    project="Demo",
    workflow_name="raise-gas",
    workflow_version_id="c41d07",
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
