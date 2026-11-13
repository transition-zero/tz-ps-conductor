"""Revision 0016 records the project and the workflow name of a workflow run."""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.workflow_run_store import (
    SqliteWorkflowRunStore,
)
from tz_ps_models import WorkflowRunRequest

_REVISION_BEFORE_THE_PROJECT = "0015"

_RUN = "workflow-run-before"

_NAMED = "workflow-run-named"

_NAMED_COLUMNS = {"project", "workflow_name"}


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _insert_workflow_run_at_0015(database_url: str) -> None:
    command.upgrade(_configuration(database_url), _REVISION_BEFORE_THE_PROJECT)
    with create_engine(database_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO workflow_runs (run_id, code_hash, values_json, status, created_at) "
                "VALUES (:run_id, 'abc', '{}', 'running', '2020-01-01T00:00:00+00:00')"
            ),
            {"run_id": _RUN},
        )


def test_a_run_from_before_the_project_names_no_project_and_no_workflow(
    database_url: str,
) -> None:
    # Arrange
    _insert_workflow_run_at_0015(database_url)

    # Act
    store = SqliteWorkflowRunStore(database_url)

    # Assert
    request = store.get(_RUN).request
    assert (request.project, request.workflow_name) == (None, None)


def test_the_downgrade_removes_the_project_and_keeps_the_workflow_runs(
    database_url: str,
) -> None:
    # Arrange
    _insert_workflow_run_at_0015(database_url)
    named = WorkflowRunRequest(
        code_hash="abc", values={}, project="Demo", workflow_name="raise-gas"
    )
    SqliteWorkflowRunStore(database_url).create(_NAMED, named, executor_id="e-1")

    # Act
    command.downgrade(_configuration(database_url), _REVISION_BEFORE_THE_PROJECT)

    # Assert
    columns = inspect(create_engine(database_url)).get_columns("workflow_runs")
    assert not _NAMED_COLUMNS & {column["name"] for column in columns}
    with create_engine(database_url).connect() as connection:
        run_ids = connection.execute(text("SELECT run_id FROM workflow_runs")).scalars().all()
    assert sorted(run_ids) == [_RUN, _NAMED]
