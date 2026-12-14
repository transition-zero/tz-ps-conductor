"""Revision 0035 keys the guard of one live run on the stored workflow, and keeps the
version a save ran, on PostgreSQL, as 0037 does on SQLite."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime

import pytest
from alembic import command
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import (
    SavedStepOutputFilter,
    StorageConfig,
    WarehouseKind,
    build_workflow_run_store,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_models import WorkflowRunRequest

_REVISION_BEFORE_THE_FIRST_VERSION = "0034"

_RUN = "workflow-run-before"

_STARTED = datetime(2020, 1, 1, tzinfo=UTC)

_INSERT_WORKFLOW_RUN = (
    "INSERT INTO workflow_runs (run_id, project, workflow_name, workflow_version_id, code_hash, "
    "values_json, steps_json, solve_params_json, status, created_at) VALUES (:run_id, 'Demo', "
    "'raise-gas', 'v1', 'abc', '{}', '[]', '{}', 'running', :started_at)"
)

_INSERT_SAVE = (
    "INSERT INTO workflow_run_saves (run_id, step_key, network_project, network_name, "
    "version_id, saved_at, project, workflow_name) VALUES (:run_id, 'save', 'Demo', "
    "'data-centre-160', 'n1', :started_at, 'Demo', 'raise-gas')"
)


def _upgrade_to_the_revision_before_the_first_version(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.upgrade(configuration, _REVISION_BEFORE_THE_FIRST_VERSION)


def _insert_a_save_before_the_first_version(url: str) -> None:
    async def insert() -> None:
        engine = create_async_engine(url, poolclass=NullPool)
        try:
            async with engine.begin() as connection:
                await connection.run_sync(_upgrade_to_the_revision_before_the_first_version)
                rows = {"run_id": _RUN, "started_at": _STARTED}
                await connection.execute(text(_INSERT_WORKFLOW_RUN), rows)
                await connection.execute(text(_INSERT_SAVE), rows)
        finally:
            await engine.dispose()

    asyncio.run(insert())


def test_a_save_from_before_the_upgrade_reads_under_its_workflow_s_name_now(
    postgresql_url: str,
) -> None:
    # Arrange
    _insert_a_save_before_the_first_version(postgresql_url)

    # Act
    store = build_workflow_run_store(
        StorageConfig(
            warehouse_kind=WarehouseKind.POSTGRESQL,
            warehouse_settings=PostgresqlSettings(url=postgresql_url),
        )
    )

    # Assert
    renamed = SavedStepOutputFilter(
        workflow_name="raise-gas-price", workflow_names_by_version={"v1": "raise-gas-price"}
    )
    assert [saved.workflow_run_id for saved in store.list_saved_step_outputs(renamed)] == [_RUN]
    assert store.get(_RUN).request.workflow_first_version_id is None


def _downgrade_to_the_revision_before_the_first_version(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.downgrade(configuration, _REVISION_BEFORE_THE_FIRST_VERSION)


def _create_two_live_runs_under_one_name(url: str) -> None:
    """A workflow renamed while its run is live, and a new workflow under the name it left."""
    store = build_workflow_run_store(
        StorageConfig(
            warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_settings=PostgresqlSettings(url=url)
        )
    )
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
    postgresql_url: str,
) -> None:
    # Arrange
    _create_two_live_runs_under_one_name(postgresql_url)

    async def downgrade() -> None:
        engine = create_async_engine(postgresql_url, poolclass=NullPool)
        try:
            async with engine.begin() as connection:
                await connection.run_sync(_downgrade_to_the_revision_before_the_first_version)
        finally:
            await engine.dispose()

    # Act, Assert
    with pytest.raises(NotImplementedError, match="'new', 'renamed'"):
        asyncio.run(downgrade())
