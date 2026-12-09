"""Revision 0036 keeps the variable names a workflow run's request gave a value for."""

from __future__ import annotations

from datetime import UTC, datetime

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.workflow_run_store import (
    SqliteWorkflowRunStore,
)
from tz_ps_models import WorkflowRunRequest

_REVISION_BEFORE_THE_NAMES = "0035"

_RUN = "workflow-run-before"

_RUN_WITH_NAMES = "workflow-run-with-names"

_STARTED = datetime(2020, 1, 1, tzinfo=UTC)


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _insert_run_before_the_names(database_url: str) -> None:
    command.upgrade(_configuration(database_url), _REVISION_BEFORE_THE_NAMES)
    with create_engine(database_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO workflow_runs (run_id, code_hash, values_json, status, created_at) "
                "VALUES (:run_id, 'abc', '{\"step_mw\": 20.0}', 'succeeded', :started_at)"
            ),
            {"run_id": _RUN, "started_at": _STARTED.isoformat()},
        )


def test_a_run_from_before_the_names_reads_back_naming_no_variable(database_url: str) -> None:
    # Arrange
    _insert_run_before_the_names(database_url)

    # Act
    store = SqliteWorkflowRunStore(database_url)

    # Assert
    assert store.get(_RUN).request.given_variable_names is None


def test_the_downgrade_removes_the_names_and_keeps_the_runs(database_url: str) -> None:
    # Arrange
    _insert_run_before_the_names(database_url)
    store = SqliteWorkflowRunStore(database_url)
    request = WorkflowRunRequest(
        code_hash="abc", values={"step_mw": 20.0}, given_variable_names=("step_mw",)
    )
    store.create(_RUN_WITH_NAMES, request, executor_id="e-1")

    # Act
    command.downgrade(_configuration(database_url), _REVISION_BEFORE_THE_NAMES)

    # Assert
    database = inspect(create_engine(database_url))
    columns = {column["name"] for column in database.get_columns("workflow_runs")}
    assert "given_variable_names_json" not in columns
    with create_engine(database_url).connect() as connection:
        runs = connection.execute(text("SELECT run_id FROM workflow_runs")).scalars().all()
    assert sorted(runs) == sorted([_RUN, _RUN_WITH_NAMES])
