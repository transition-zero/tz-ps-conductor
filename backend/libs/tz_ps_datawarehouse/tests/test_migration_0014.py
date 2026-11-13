"""Revision 0014 adds the heartbeats, and the executor and the steps of a workflow run."""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.workflow_run_store import (
    SqliteWorkflowRunStore,
)

_REVISION_BEFORE_THE_TAKE_OVER = "0013"

_RUN = "workflow-run-before"


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _insert_workflow_run_at_0013(database_url: str) -> None:
    command.upgrade(_configuration(database_url), _REVISION_BEFORE_THE_TAKE_OVER)
    with create_engine(database_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO workflow_runs (run_id, code_hash, values_json, status, created_at) "
                "VALUES (:run_id, 'abc', '{}', 'running', '2020-01-01T00:00:00+00:00')"
            ),
            {"run_id": _RUN},
        )


def test_a_run_from_before_the_take_over_has_no_executor_so_any_process_can_take_it(
    database_url: str,
) -> None:
    # Arrange
    _insert_workflow_run_at_0013(database_url)

    # Act
    store = SqliteWorkflowRunStore(database_url)

    # Assert
    record = store.get(_RUN)
    assert (record.executor_id, record.request.steps) == (None, ())
    assert [run.run_id for run in store.list_unowned_runs(since=0.0)] == [_RUN]


def test_the_downgrade_removes_the_heartbeats_and_keeps_the_workflow_runs(
    database_url: str,
) -> None:
    # Arrange
    _insert_workflow_run_at_0013(database_url)
    SqliteWorkflowRunStore(database_url)

    # Act
    command.downgrade(_configuration(database_url), _REVISION_BEFORE_THE_TAKE_OVER)

    # Assert
    inspector = inspect(create_engine(database_url))
    assert "executor_heartbeats" not in inspector.get_table_names()
    columns = {column["name"] for column in inspector.get_columns("workflow_runs")}
    assert not {"executor_id", "steps_json"} & columns
    with create_engine(database_url).connect() as connection:
        run_ids = connection.execute(text("SELECT run_id FROM workflow_runs")).scalars().all()
    assert run_ids == [_RUN]
