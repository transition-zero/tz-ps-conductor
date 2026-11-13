"""Revision 0013 gives a workflow run a note, beside the workflow runs that 0012 made."""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.workflow_run_store import (
    SqliteWorkflowRunStore,
)
from tz_ps_models import WorkflowRunStatus

_REVISION_BEFORE_THE_NOTE = "0012"

_RUN = "workflow-run-before"


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _insert_workflow_run_at_0012(database_url: str) -> None:
    command.upgrade(_configuration(database_url), _REVISION_BEFORE_THE_NOTE)
    with create_engine(database_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO workflow_runs (run_id, code_hash, values_json, status, created_at) "
                "VALUES (:run_id, 'abc', '{}', 'running', '2020-01-01T00:00:00+00:00')"
            ),
            {"run_id": _RUN},
        )


def _list_columns(database_url: str) -> set[str]:
    columns = inspect(create_engine(database_url)).get_columns("workflow_runs")
    return {column["name"] for column in columns}


def test_a_workflow_run_from_before_the_note_reads_back_with_none_and_can_take_one(
    database_url: str,
) -> None:
    # Arrange
    _insert_workflow_run_at_0012(database_url)

    # Act
    store = SqliteWorkflowRunStore(database_url)

    # Assert
    assert store.get(_RUN).note is None
    store.record_outcome(_RUN, None, WorkflowRunStatus.FAILED, note="the stored code cannot run")
    assert store.get(_RUN).state.note == "the stored code cannot run"


def test_the_downgrade_removes_the_note_and_keeps_the_workflow_runs(database_url: str) -> None:
    # Arrange
    _insert_workflow_run_at_0012(database_url)
    SqliteWorkflowRunStore(database_url).record_outcome(
        _RUN, None, WorkflowRunStatus.FAILED, note="a note"
    )

    # Act
    command.downgrade(_configuration(database_url), _REVISION_BEFORE_THE_NOTE)

    # Assert
    assert "note" not in _list_columns(database_url)
    with create_engine(database_url).connect() as connection:
        statuses = connection.execute(text("SELECT status FROM workflow_runs")).scalars().all()
    assert statuses == ["failed"]
