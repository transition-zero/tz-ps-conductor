"""Revision 0012 adds the workflow runs and their steps, beside the runs that the lower
revisions made."""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_datawarehouse.adapters.outbound.sqlite.workflow_run_store import (
    SqliteWorkflowRunStore,
)
from tz_ps_models import WorkflowRunRequest, WorkflowRunStatus

_REVISION_BEFORE_WORKFLOW_RUNS = "0011"

_RUN = "run-before"

_WORKFLOW_TABLES = {"workflow_runs", "workflow_steps"}


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _insert_run_at_0011(database_url: str) -> None:
    command.upgrade(_configuration(database_url), _REVISION_BEFORE_WORKFLOW_RUNS)
    with create_engine(database_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO runs (run_id, network_project, network_name, network_version_id, "
                "input_kind, target_kind, solve_params_json, created_at) VALUES (:run_id, "
                "'acme', 'baseline', 'v1', 'stored-version', 'new-version', '{}', "
                "'2020-01-01T00:00:00+00:00')"
            ),
            {"run_id": _RUN},
        )
        connection.execute(
            text(
                "INSERT INTO jobs (job_id, run_id, status, created_at) VALUES "
                "('job-before', :run_id, 'submitted', '2020-01-01T00:00:00+00:00')"
            ),
            {"run_id": _RUN},
        )


def _list_tables(database_url: str) -> set[str]:
    return set(inspect(create_engine(database_url)).get_table_names())


def test_a_database_that_the_lower_revisions_made_keeps_its_runs_and_gains_workflow_runs(
    database_url: str,
) -> None:
    # Arrange
    _insert_run_at_0011(database_url)

    # Act
    store = SqliteWorkflowRunStore(database_url)

    # Assert
    created = store.create(
        "workflow-run", WorkflowRunRequest(code_hash="abc", values={}), executor_id="executor-1"
    )
    assert created.status is WorkflowRunStatus.QUEUED
    assert SqliteRunStore(database_url).exists(_RUN)


def test_the_downgrade_removes_the_workflow_runs_and_keeps_the_runs(database_url: str) -> None:
    # Arrange
    _insert_run_at_0011(database_url)
    store = SqliteWorkflowRunStore(database_url)
    store.create(
        "workflow-run", WorkflowRunRequest(code_hash="abc", values={}), executor_id="executor-1"
    )

    # Act
    command.downgrade(_configuration(database_url), _REVISION_BEFORE_WORKFLOW_RUNS)

    # Assert
    assert not _WORKFLOW_TABLES & _list_tables(database_url)
    with create_engine(database_url).connect() as connection:
        run_ids = connection.execute(text("SELECT run_id FROM runs")).scalars().all()
    assert run_ids == [_RUN]
