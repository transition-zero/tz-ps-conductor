"""Revision 0037 keys the guard of one live run on the stored workflow, and keeps the
version a save ran."""

from __future__ import annotations

from datetime import UTC, datetime

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, text
from tz_ps_datawarehouse import SavedStepOutputFilter
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.workflow_run_store import (
    SqliteWorkflowRunStore,
)
from tz_ps_models import WorkflowRunRequest

_REVISION_BEFORE_THE_FIRST_VERSION = "0036"

_RUN = "workflow-run-before"

_STARTED = datetime(2020, 1, 1, tzinfo=UTC)


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _insert_a_save_before_the_first_version(database_url: str) -> None:
    command.upgrade(_configuration(database_url), _REVISION_BEFORE_THE_FIRST_VERSION)
    rows = {"run_id": _RUN, "started_at": _STARTED.isoformat()}
    with create_engine(database_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO workflow_runs (run_id, project, workflow_name, workflow_version_id, "
                "code_hash, values_json, status, created_at) VALUES (:run_id, 'Demo', "
                "'raise-gas', 'v1', 'abc', '{}', 'running', :started_at)"
            ),
            rows,
        )
        connection.execute(
            text(
                "INSERT INTO workflow_run_saves (run_id, step_key, network_project, "
                "network_name, version_id, saved_at, project, workflow_name) VALUES (:run_id, "
                "'save', 'Demo', 'data-centre-160', 'n1', :started_at, 'Demo', 'raise-gas')"
            ),
            rows,
        )


def test_a_save_from_before_the_upgrade_reads_under_its_workflow_s_name_now(
    database_url: str,
) -> None:
    # Arrange
    _insert_a_save_before_the_first_version(database_url)

    # Act
    store = SqliteWorkflowRunStore(database_url)

    # Assert
    renamed = SavedStepOutputFilter(
        workflow_name="raise-gas-price", workflow_names_by_version={"v1": "raise-gas-price"}
    )
    assert [saved.workflow_run_id for saved in store.list_saved_step_outputs(renamed)] == [_RUN]
    assert store.get(_RUN).request.workflow_first_version_id is None


def _create_two_live_runs_under_one_name(database_url: str) -> None:
    """A workflow renamed while its run is live, and a new workflow under the name it left."""
    store = SqliteWorkflowRunStore(database_url)
    stored = WorkflowRunRequest(
        code_hash="abc", values={}, project="Demo", workflow_name="raise-gas"
    )
    for run_id, version_id, first_version_id in (("renamed", "v2", "v1"), ("new", "w1", "w1")):
        request = stored.model_copy(
            update={
                "workflow_version_id": version_id,
                "workflow_first_version_id": first_version_id,
            }
        )
        store.create(run_id, request, executor_id="e-1")


def test_the_downgrade_refuses_while_two_live_runs_share_a_name_and_names_them(
    database_url: str,
) -> None:
    # Arrange
    _create_two_live_runs_under_one_name(database_url)

    # Act, Assert
    with pytest.raises(NotImplementedError, match="'new', 'renamed'"):
        command.downgrade(_configuration(database_url), _REVISION_BEFORE_THE_FIRST_VERSION)
