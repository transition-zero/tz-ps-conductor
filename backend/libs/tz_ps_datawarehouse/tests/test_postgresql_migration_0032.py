"""Revision 0032 keeps the variable names a workflow run's request gave a value for, on
PostgreSQL, as 0036 does on SQLite."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from alembic import command
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import StorageConfig, WarehouseKind, build_workflow_run_store
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_models import WorkflowRunRequest

_REVISION_BEFORE_THE_NAMES = "0031"

_RUN = "workflow-run-before"

_RUN_WITH_NAMES = "workflow-run-with-names"

_STARTED = datetime(2020, 1, 1, tzinfo=UTC)

_INSERT_WORKFLOW_RUN = (
    "INSERT INTO workflow_runs (run_id, code_hash, values_json, steps_json, solve_params_json, "
    "status, created_at) VALUES (:run_id, 'abc', '{\"step_mw\": 20.0}', '[]', '{}', 'succeeded', "
    ":started_at)"
)

_SELECT_THE_NAMES_COLUMN = (
    "SELECT column_name FROM information_schema.columns WHERE column_name = "
    "'given_variable_names_json'"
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


def _upgrade_to_the_revision_before_the_names(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.upgrade(configuration, _REVISION_BEFORE_THE_NAMES)


def _downgrade_to_the_revision_before_the_names(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.downgrade(configuration, _REVISION_BEFORE_THE_NAMES)


def _insert_run_before_the_names(url: str) -> None:
    async def insert(connection: AsyncConnection) -> None:
        await connection.run_sync(_upgrade_to_the_revision_before_the_names)
        await connection.execute(
            text(_INSERT_WORKFLOW_RUN), {"run_id": _RUN, "started_at": _STARTED}
        )

    _run_on_a_connection(url, insert)


def _build_storage(url: str) -> StorageConfig:
    return StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_settings=PostgresqlSettings(url=url)
    )


def test_a_run_from_before_the_names_reads_back_naming_no_variable(postgresql_url: str) -> None:
    # Arrange
    _insert_run_before_the_names(postgresql_url)

    # Act
    store = build_workflow_run_store(_build_storage(postgresql_url))

    # Assert
    assert store.get(_RUN).request.given_variable_names is None


def test_the_downgrade_removes_the_names_and_keeps_the_runs(
    postgresql_url: str, read_postgresql: Callable[..., list[Any]]
) -> None:
    # Arrange
    _insert_run_before_the_names(postgresql_url)
    store = build_workflow_run_store(_build_storage(postgresql_url))
    request = WorkflowRunRequest(
        code_hash="abc", values={"step_mw": 20.0}, given_variable_names=("step_mw",)
    )
    store.create(_RUN_WITH_NAMES, request, executor_id="e-1")

    # Act
    _run_on_a_connection(
        postgresql_url,
        lambda connection: connection.run_sync(_downgrade_to_the_revision_before_the_names),
    )

    # Assert
    assert read_postgresql(postgresql_url, _SELECT_THE_NAMES_COLUMN) == []
    assert read_postgresql(postgresql_url, "SELECT run_id FROM workflow_runs ORDER BY run_id") == [
        (_RUN,),
        (_RUN_WITH_NAMES,),
    ]
