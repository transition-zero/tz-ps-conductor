"""Revision 0006 records the project and the workflow name of a workflow run on PostgreSQL,
as 0016 does on SQLite."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any

from alembic import command
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import StorageConfig, WarehouseKind, build_workflow_run_store
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_models import WorkflowRunRequest

_REVISION_BEFORE_THE_PROJECT = "0005"

_RUN = "workflow-run-before"

_NAMED = "workflow-run-named"

_INSERT_WORKFLOW_RUN = (
    "INSERT INTO workflow_runs (run_id, code_hash, values_json, steps_json, solve_params_json, "
    "status, created_at) VALUES (:run_id, 'abc', '{}', '[]', '{}', 'running', now())"
)

_SELECT_NAMED_COLUMNS = (
    "SELECT column_name FROM information_schema.columns WHERE table_name = 'workflow_runs' "
    "AND column_name IN ('project', 'workflow_name')"
)


def _run_on_a_connection(url: str, work: Callable[[AsyncConnection], Any]) -> None:
    async def run() -> None:
        engine = create_async_engine(url, poolclass=NullPool)
        try:
            async with engine.begin() as connection:
                await work(connection)
        finally:
            await engine.dispose()

    asyncio.run(run())


def _upgrade_to_the_revision_before_the_project(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.upgrade(configuration, _REVISION_BEFORE_THE_PROJECT)


def _downgrade_to_the_revision_before_the_project(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.downgrade(configuration, _REVISION_BEFORE_THE_PROJECT)


def _insert_workflow_run_at_0005(url: str) -> None:
    async def insert(connection: AsyncConnection) -> None:
        await connection.run_sync(_upgrade_to_the_revision_before_the_project)
        await connection.execute(text(_INSERT_WORKFLOW_RUN), {"run_id": _RUN})

    _run_on_a_connection(url, insert)


def _build_storage(url: str) -> StorageConfig:
    return StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_settings=PostgresqlSettings(url=url)
    )


def test_a_run_from_before_the_project_names_no_project_and_no_workflow(
    postgresql_url: str,
) -> None:
    # Arrange
    _insert_workflow_run_at_0005(postgresql_url)

    # Act
    store = build_workflow_run_store(_build_storage(postgresql_url))

    # Assert
    request = store.get(_RUN).request
    assert (request.project, request.workflow_name) == (None, None)


def test_the_downgrade_removes_the_project_and_keeps_the_workflow_runs(
    postgresql_url: str, read_postgresql: Callable[..., list[Any]]
) -> None:
    # Arrange
    _insert_workflow_run_at_0005(postgresql_url)
    named = WorkflowRunRequest(
        code_hash="abc", values={}, project="Demo", workflow_name="raise-gas"
    )
    build_workflow_run_store(_build_storage(postgresql_url)).create(
        _NAMED, named, executor_id="executor-1"
    )

    # Act
    _run_on_a_connection(
        postgresql_url,
        lambda connection: connection.run_sync(_downgrade_to_the_revision_before_the_project),
    )

    # Assert
    assert read_postgresql(postgresql_url, _SELECT_NAMED_COLUMNS) == []
    assert read_postgresql(postgresql_url, "SELECT run_id FROM workflow_runs ORDER BY run_id") == [
        (_RUN,),
        (_NAMED,),
    ]
