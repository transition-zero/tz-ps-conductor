"""Revision 0035 keeps the earlier run of a run from a step, and the run that a reused row
reads."""

from __future__ import annotations

from datetime import UTC, datetime

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.workflow_run_store import (
    SqliteWorkflowRunStore,
)
from tz_ps_models import StepRecord, StepStatus, WorkflowRunRequest

_REVISION_BEFORE_THE_REUSE = "0034"

_RUN = "workflow-run-before"

_FROM_A_STEP = "workflow-run-from-a-step"

_STARTED = datetime(2020, 1, 1, tzinfo=UTC)


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _insert_run_and_step_before_the_reuse(database_url: str) -> None:
    command.upgrade(_configuration(database_url), _REVISION_BEFORE_THE_REUSE)
    with create_engine(database_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO workflow_runs (run_id, code_hash, values_json, status, created_at) "
                "VALUES (:run_id, 'abc', '{}', 'running', :started_at)"
            ),
            {"run_id": _RUN, "started_at": _STARTED.isoformat()},
        )
        connection.execute(
            text(
                "INSERT INTO workflow_steps (run_id, step_key, status, started_at) "
                "VALUES (:run_id, 'years/1', 'running', :started_at)"
            ),
            {"run_id": _RUN, "started_at": _STARTED.isoformat()},
        )


def test_a_run_and_a_step_from_before_the_reuse_read_back_with_no_earlier_run(
    database_url: str,
) -> None:
    # Arrange
    _insert_run_and_step_before_the_reuse(database_url)

    # Act
    store = SqliteWorkflowRunStore(database_url)

    # Assert
    request = store.get(_RUN).request
    assert (request.from_run_id, request.from_step_key) == (None, None)
    assert store.list_steps(_RUN) == [
        StepRecord(step_key="years/1", status=StepStatus.RUNNING, started_at=_STARTED)
    ]


def test_the_downgrade_removes_the_reuse_and_keeps_the_runs_and_the_steps(
    database_url: str,
) -> None:
    # Arrange
    _insert_run_and_step_before_the_reuse(database_url)
    store = SqliteWorkflowRunStore(database_url)
    request = WorkflowRunRequest(
        code_hash="abc", values={}, from_run_id=_RUN, from_step_key="years/2"
    )
    store.create(_FROM_A_STEP, request, executor_id="e-1")
    store.record_steps(_FROM_A_STEP, [_build_succeeded_step()])

    # Act
    command.downgrade(_configuration(database_url), _REVISION_BEFORE_THE_REUSE)

    # Assert
    database = inspect(create_engine(database_url))
    run_columns = {column["name"] for column in database.get_columns("workflow_runs")}
    step_columns = {column["name"] for column in database.get_columns("workflow_steps")}
    assert not {"from_run_id", "from_step_key"} & run_columns
    assert "reused_from_run_id" not in step_columns
    with create_engine(database_url).connect() as connection:
        runs = connection.execute(text("SELECT run_id FROM workflow_runs")).scalars().all()
        steps = connection.execute(text("SELECT run_id FROM workflow_steps")).scalars().all()
    assert sorted(runs) == [_RUN, _FROM_A_STEP]
    assert sorted(steps) == [_RUN, _FROM_A_STEP]


def test_the_downgrade_refuses_while_a_row_is_reused(database_url: str) -> None:
    # Arrange
    _insert_run_and_step_before_the_reuse(database_url)
    store = SqliteWorkflowRunStore(database_url)
    request = WorkflowRunRequest(
        code_hash="abc", values={}, from_run_id=_RUN, from_step_key="years/2"
    )
    store.create(_FROM_A_STEP, request, executor_id="e-1")
    store.record_steps(_FROM_A_STEP, [_build_reused_step()])

    # Act, Assert
    with pytest.raises(NotImplementedError, match="while a row is reused"):
        command.downgrade(_configuration(database_url), _REVISION_BEFORE_THE_REUSE)


def _build_succeeded_step() -> StepRecord:
    return StepRecord(
        step_key="years/1",
        status=StepStatus.SUCCEEDED,
        started_at=_STARTED,
        finished_at=_STARTED,
    )


def _build_reused_step() -> StepRecord:
    return StepRecord(
        step_key="years/1",
        status=StepStatus.REUSED,
        started_at=_STARTED,
        finished_at=_STARTED,
        reused_from_run_id=_RUN,
    )
