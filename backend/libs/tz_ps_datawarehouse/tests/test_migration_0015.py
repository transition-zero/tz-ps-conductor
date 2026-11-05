"""Revision 0015 lets a workflow run be marked to stop."""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.workflow_run_store import (
    SqliteWorkflowRunStore,
)

_REVISION_BEFORE_CANCEL = "0014"

_RUN = "workflow-run-before"


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _insert_workflow_run_at_0014(database_url: str) -> None:
    command.upgrade(_configuration(database_url), _REVISION_BEFORE_CANCEL)
    with create_engine(database_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO workflow_runs (run_id, code_hash, values_json, status, created_at) "
                "VALUES (:run_id, 'abc', '{}', 'running', '2020-01-01T00:00:00+00:00')"
            ),
            {"run_id": _RUN},
        )


def test_a_run_from_before_the_cancel_is_not_cancelled_and_can_be(database_url: str) -> None:
    # Arrange
    _insert_workflow_run_at_0014(database_url)

    # Act
    store = SqliteWorkflowRunStore(database_url)

    # Assert
    assert store.get(_RUN).is_cancel_requested is False
    store.record_cancel_request(_RUN)
    assert store.get(_RUN).is_cancel_requested is True


def test_the_downgrade_removes_the_cancel_and_keeps_the_workflow_runs(database_url: str) -> None:
    # Arrange
    _insert_workflow_run_at_0014(database_url)
    SqliteWorkflowRunStore(database_url).record_cancel_request(_RUN)

    # Act
    command.downgrade(_configuration(database_url), _REVISION_BEFORE_CANCEL)

    # Assert
    columns = inspect(create_engine(database_url)).get_columns("workflow_runs")
    assert "is_cancel_requested" not in {column["name"] for column in columns}
    with create_engine(database_url).connect() as connection:
        run_ids = connection.execute(text("SELECT run_id FROM workflow_runs")).scalars().all()
    assert run_ids == [_RUN]
