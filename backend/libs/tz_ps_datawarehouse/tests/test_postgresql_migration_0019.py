"""Revision 0019 keeps the item of a pass of a loop over a list on PostgreSQL, as 0024 does on
SQLite."""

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
from tz_ps_models import StepRecord, StepStatus

_REVISION_BEFORE_THE_ITEM = "0018"

_RUN = "workflow-run-before"

_STARTED = datetime(2020, 1, 1, tzinfo=UTC)

_INSERT_WORKFLOW_RUN = (
    "INSERT INTO workflow_runs (run_id, code_hash, values_json, steps_json, solve_params_json, "
    "status, created_at) VALUES (:run_id, 'abc', '{}', '[]', '{}', 'running', :started_at)"
)

_INSERT_STEP = (
    "INSERT INTO workflow_steps (run_id, step_key, status, started_at) "
    "VALUES (:run_id, 'raise-loop/1/solve', 'running', :started_at)"
)

_SELECT_ITEM_COLUMN = (
    "SELECT column_name FROM information_schema.columns WHERE table_name = 'workflow_steps' "
    "AND column_name = 'item'"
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


def _upgrade_to_the_revision_before_the_item(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.upgrade(configuration, _REVISION_BEFORE_THE_ITEM)


def _downgrade_to_the_revision_before_the_item(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.downgrade(configuration, _REVISION_BEFORE_THE_ITEM)


def _insert_step_at_0007(url: str) -> None:
    async def insert(connection: AsyncConnection) -> None:
        await connection.run_sync(_upgrade_to_the_revision_before_the_item)
        rows = {"run_id": _RUN, "started_at": _STARTED}
        await connection.execute(text(_INSERT_WORKFLOW_RUN), rows)
        await connection.execute(text(_INSERT_STEP), rows)

    _run_on_a_connection(url, insert)


def _build_storage(url: str) -> StorageConfig:
    return StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_settings=PostgresqlSettings(url=url)
    )


def test_a_step_from_before_the_item_reads_back_with_no_item(postgresql_url: str) -> None:
    # Arrange
    _insert_step_at_0007(postgresql_url)

    # Act
    steps = build_workflow_run_store(_build_storage(postgresql_url)).list_steps(_RUN)

    # Assert
    assert steps == [
        StepRecord(step_key="raise-loop/1/solve", status=StepStatus.RUNNING, started_at=_STARTED)
    ]


def test_the_downgrade_removes_the_item_and_keeps_the_steps(
    postgresql_url: str, read_postgresql: Callable[..., list[Any]]
) -> None:
    # Arrange
    _insert_step_at_0007(postgresql_url)
    passed = StepRecord(
        step_key="years/1", status=StepStatus.RUNNING, started_at=_STARTED, item=2025
    )
    build_workflow_run_store(_build_storage(postgresql_url)).record_steps(_RUN, [passed])

    # Act
    _run_on_a_connection(
        postgresql_url,
        lambda connection: connection.run_sync(_downgrade_to_the_revision_before_the_item),
    )

    # Assert
    assert read_postgresql(postgresql_url, _SELECT_ITEM_COLUMN) == []
    assert read_postgresql(
        postgresql_url, "SELECT step_key FROM workflow_steps ORDER BY step_key"
    ) == [("raise-loop/1/solve",), ("years/1",)]
