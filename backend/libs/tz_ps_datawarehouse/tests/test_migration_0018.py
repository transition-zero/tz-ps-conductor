"""Revision 0018 keeps the item of a pass of a loop over a list."""

from __future__ import annotations

from datetime import UTC, datetime

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.workflow_run_store import (
    SqliteWorkflowRunStore,
)
from tz_ps_models import StepRecord, StepStatus

_REVISION_BEFORE_THE_ITEM = "0017"

_RUN = "workflow-run-before"

_STARTED = datetime(2020, 1, 1, tzinfo=UTC)


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _insert_step_at_0017(database_url: str) -> None:
    command.upgrade(_configuration(database_url), _REVISION_BEFORE_THE_ITEM)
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
                "VALUES (:run_id, 'raise-loop/1/solve', 'running', :started_at)"
            ),
            {"run_id": _RUN, "started_at": _STARTED.isoformat()},
        )


def test_a_step_from_before_the_item_reads_back_with_no_item(database_url: str) -> None:
    # Arrange
    _insert_step_at_0017(database_url)

    # Act
    steps = SqliteWorkflowRunStore(database_url).list_steps(_RUN)

    # Assert
    assert steps == [
        StepRecord(step_key="raise-loop/1/solve", status=StepStatus.RUNNING, started_at=_STARTED)
    ]


def test_the_downgrade_removes_the_item_and_keeps_the_steps(database_url: str) -> None:
    # Arrange
    _insert_step_at_0017(database_url)
    passed = StepRecord(
        step_key="years/1", status=StepStatus.RUNNING, started_at=_STARTED, item=2025
    )
    SqliteWorkflowRunStore(database_url).record_steps(_RUN, [passed])

    # Act
    command.downgrade(_configuration(database_url), _REVISION_BEFORE_THE_ITEM)

    # Assert
    columns = inspect(create_engine(database_url)).get_columns("workflow_steps")
    assert "item" not in {column["name"] for column in columns}
    with create_engine(database_url).connect() as connection:
        keys = connection.execute(text("SELECT step_key FROM workflow_steps")).scalars().all()
    assert sorted(keys) == ["raise-loop/1/solve", "years/1"]
