"""Revision 0030 keeps the step key that a workflow run stops after on PostgreSQL, as
0034 does on SQLite."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any

import pytest
from alembic import command
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import StorageConfig, WarehouseKind, build_workflow_run_store
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_models import WorkflowRunRequest

_REVISION_BEFORE_THE_STOP = "0029"

_RUN = "workflow-run-before"

_STOPPED = "workflow-run-stopped"

_INSERT_WORKFLOW_RUN = (
    "INSERT INTO workflow_runs (run_id, code_hash, values_json, steps_json, solve_params_json, "
    "status, created_at) VALUES (:run_id, 'abc', '{}', '[]', '{}', 'running', now())"
)

_SELECT_STOP_COLUMN = (
    "SELECT column_name FROM information_schema.columns WHERE table_name = 'workflow_runs' "
    "AND column_name = 'up_to_step_key'"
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


def _upgrade_to_the_revision_before_the_stop(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.upgrade(configuration, _REVISION_BEFORE_THE_STOP)


def _downgrade_to_the_revision_before_the_stop(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.downgrade(configuration, _REVISION_BEFORE_THE_STOP)


def _insert_workflow_run_before_the_stop(url: str) -> None:
    async def insert(connection: AsyncConnection) -> None:
        await connection.run_sync(_upgrade_to_the_revision_before_the_stop)
        await connection.execute(text(_INSERT_WORKFLOW_RUN), {"run_id": _RUN})

    _run_on_a_connection(url, insert)


def _build_storage(url: str) -> StorageConfig:
    return StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_settings=PostgresqlSettings(url=url)
    )


def test_a_run_from_before_the_stop_reads_back_with_no_stop(postgresql_url: str) -> None:
    # Arrange
    _insert_workflow_run_before_the_stop(postgresql_url)

    # Act
    store = build_workflow_run_store(_build_storage(postgresql_url))

    # Assert
    assert store.get(_RUN).request.up_to_step_key is None


def test_the_downgrade_removes_the_stop_and_keeps_the_workflow_runs(
    postgresql_url: str, read_postgresql: Callable[..., list[Any]]
) -> None:
    # Arrange
    _insert_workflow_run_before_the_stop(postgresql_url)
    stopped = WorkflowRunRequest(code_hash="abc", values={}, up_to_step_key="years/7")
    build_workflow_run_store(_build_storage(postgresql_url)).create(
        _STOPPED, stopped, executor_id="e-1"
    )

    # Act
    _run_on_a_connection(
        postgresql_url,
        lambda connection: connection.run_sync(_downgrade_to_the_revision_before_the_stop),
    )

    # Assert
    assert read_postgresql(postgresql_url, _SELECT_STOP_COLUMN) == []
    assert read_postgresql(postgresql_url, "SELECT run_id FROM workflow_runs ORDER BY run_id") == [
        (_RUN,),
        (_STOPPED,),
    ]


def test_the_downgrade_refuses_while_a_run_is_stopped(postgresql_url: str) -> None:
    # Arrange
    _insert_workflow_run_before_the_stop(postgresql_url)
    stopped = WorkflowRunRequest(code_hash="abc", values={}, up_to_step_key="years/7")
    build_workflow_run_store(_build_storage(postgresql_url)).create(
        _STOPPED, stopped, executor_id="e-1"
    )
    _run_on_a_connection(postgresql_url, _mark_the_run_stopped)

    # Act, Assert
    with pytest.raises(NotImplementedError, match="while a run or a step is stopped"):
        _run_on_a_connection(
            postgresql_url,
            lambda connection: connection.run_sync(_downgrade_to_the_revision_before_the_stop),
        )


async def _mark_the_run_stopped(connection: AsyncConnection) -> None:
    await connection.execute(
        text("UPDATE workflow_runs SET status = 'stopped' WHERE run_id = :run_id"),
        {"run_id": _STOPPED},
    )
