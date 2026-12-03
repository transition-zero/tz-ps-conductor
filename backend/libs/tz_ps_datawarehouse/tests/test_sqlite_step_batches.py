"""An SQLite before 3.32 takes 999 bound values in one statement, and a step row binds 10."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import Engine, event
from tz_ps_datawarehouse.adapters.outbound.sqlite.workflow_run_store import (
    SqliteWorkflowRunStore,
)
from tz_ps_models import StepRecord, StepStatus, WorkflowRunRequest

_RUN = "workflow-run"

_STARTED = datetime(2030, 1, 1, tzinfo=UTC)

_OLD_LIMIT = 999


def _take_the_old_limit(connection: sqlite3.Connection, _: Any) -> None:
    connection.setlimit(sqlite3.SQLITE_LIMIT_VARIABLE_NUMBER, _OLD_LIMIT)


@pytest.fixture
def old_sqlite_limit() -> Iterator[None]:
    event.listen(Engine, "connect", _take_the_old_limit)
    yield
    event.remove(Engine, "connect", _take_the_old_limit)


def test_a_batch_of_steps_is_recorded_where_one_statement_binds_999_values(
    database_url: str, old_sqlite_limit: None
) -> None:
    # Arrange
    store = SqliteWorkflowRunStore(database_url)
    store.create(_RUN, WorkflowRunRequest(code_hash="abc", values={}), executor_id="e-1")
    steps = [
        StepRecord(step_key=f"years/{number}", status=StepStatus.RUNNING, started_at=_STARTED)
        for number in range(1, 251)
    ]

    # Act
    store.record_steps(_RUN, steps)

    # Assert
    assert store.list_steps(_RUN) == steps
