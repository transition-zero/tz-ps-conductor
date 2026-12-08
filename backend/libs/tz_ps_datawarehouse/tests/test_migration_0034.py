"""Revision 0034 keeps the step key that a workflow run stops after."""

from __future__ import annotations

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.workflow_run_store import (
    SqliteWorkflowRunStore,
)
from tz_ps_models import WorkflowRunRequest

_REVISION_BEFORE_THE_STOP = "0033"

_RUN = "workflow-run-before"

_STOPPED = "workflow-run-stopped"


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _insert_workflow_run_before_the_stop(database_url: str) -> None:
    command.upgrade(_configuration(database_url), _REVISION_BEFORE_THE_STOP)
    with create_engine(database_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO workflow_runs (run_id, code_hash, values_json, status, created_at) "
                "VALUES (:run_id, 'abc', '{}', 'running', '2020-01-01T00:00:00+00:00')"
            ),
            {"run_id": _RUN},
        )


def test_a_run_from_before_the_stop_reads_back_with_no_stop(database_url: str) -> None:
    # Arrange
    _insert_workflow_run_before_the_stop(database_url)

    # Act
    store = SqliteWorkflowRunStore(database_url)

    # Assert
    assert store.get(_RUN).request.up_to_step_key is None


def test_the_downgrade_removes_the_stop_and_keeps_the_workflow_runs(database_url: str) -> None:
    # Arrange
    _insert_workflow_run_before_the_stop(database_url)
    stopped = WorkflowRunRequest(code_hash="abc", values={}, up_to_step_key="years/7")
    SqliteWorkflowRunStore(database_url).create(_STOPPED, stopped, executor_id="e-1")

    # Act
    command.downgrade(_configuration(database_url), _REVISION_BEFORE_THE_STOP)

    # Assert
    columns = inspect(create_engine(database_url)).get_columns("workflow_runs")
    assert "up_to_step_key" not in {column["name"] for column in columns}
    with create_engine(database_url).connect() as connection:
        run_ids = connection.execute(text("SELECT run_id FROM workflow_runs")).scalars().all()
    assert sorted(run_ids) == [_RUN, _STOPPED]


def test_the_downgrade_refuses_while_a_run_is_stopped(database_url: str) -> None:
    # Arrange
    _insert_workflow_run_before_the_stop(database_url)
    stopped = WorkflowRunRequest(code_hash="abc", values={}, up_to_step_key="years/7")
    SqliteWorkflowRunStore(database_url).create(_STOPPED, stopped, executor_id="e-1")
    with create_engine(database_url).begin() as connection:
        connection.execute(
            text("UPDATE workflow_runs SET status = 'stopped' WHERE run_id = :run_id"),
            {"run_id": _STOPPED},
        )

    # Act, Assert
    with pytest.raises(NotImplementedError, match="while a run or a step is stopped"):
        command.downgrade(_configuration(database_url), _REVISION_BEFORE_THE_STOP)
