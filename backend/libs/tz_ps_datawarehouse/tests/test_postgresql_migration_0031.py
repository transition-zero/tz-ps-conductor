"""Revision 0031 keeps the earlier run of a run from a step, and the run that a reused row
reads, on PostgreSQL, as 0035 does on SQLite."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

import pytest
from alembic import command
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import StorageConfig, WarehouseKind, build_workflow_run_store
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_models import StepRecord, StepStatus, WorkflowRunRequest

_REVISION_BEFORE_THE_REUSE = "0030"

_RUN = "workflow-run-before"

_FROM_A_STEP = "workflow-run-from-a-step"

_STARTED = datetime(2020, 1, 1, tzinfo=UTC)

_INSERT_WORKFLOW_RUN = (
    "INSERT INTO workflow_runs (run_id, code_hash, values_json, steps_json, solve_params_json, "
    "status, created_at) VALUES (:run_id, 'abc', '{}', '[]', '{}', 'running', :started_at)"
)

_INSERT_STEP = (
    "INSERT INTO workflow_steps (run_id, step_key, status, started_at) "
    "VALUES (:run_id, 'years/1', 'running', :started_at)"
)

_SELECT_REUSE_COLUMNS = (
    "SELECT column_name FROM information_schema.columns WHERE column_name IN "
    "('from_run_id', 'from_step_key', 'reused_from_run_id')"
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


def _upgrade_to_the_revision_before_the_reuse(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.upgrade(configuration, _REVISION_BEFORE_THE_REUSE)


def _downgrade_to_the_revision_before_the_reuse(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.downgrade(configuration, _REVISION_BEFORE_THE_REUSE)


def _insert_run_and_step_before_the_reuse(url: str) -> None:
    async def insert(connection: AsyncConnection) -> None:
        await connection.run_sync(_upgrade_to_the_revision_before_the_reuse)
        rows = {"run_id": _RUN, "started_at": _STARTED}
        await connection.execute(text(_INSERT_WORKFLOW_RUN), rows)
        await connection.execute(text(_INSERT_STEP), rows)

    _run_on_a_connection(url, insert)


def _build_storage(url: str) -> StorageConfig:
    return StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_settings=PostgresqlSettings(url=url)
    )


def test_a_run_and_a_step_from_before_the_reuse_read_back_with_no_earlier_run(
    postgresql_url: str,
) -> None:
    # Arrange
    _insert_run_and_step_before_the_reuse(postgresql_url)

    # Act
    store = build_workflow_run_store(_build_storage(postgresql_url))

    # Assert
    request = store.get(_RUN).request
    assert (request.from_run_id, request.from_step_key) == (None, None)
    assert store.list_steps(_RUN) == [
        StepRecord(step_key="years/1", status=StepStatus.RUNNING, started_at=_STARTED)
    ]


def test_the_downgrade_removes_the_reuse_and_keeps_the_runs_and_the_steps(
    postgresql_url: str, read_postgresql: Callable[..., list[Any]]
) -> None:
    # Arrange
    _insert_run_and_step_before_the_reuse(postgresql_url)
    store = build_workflow_run_store(_build_storage(postgresql_url))
    request = WorkflowRunRequest(
        code_hash="abc", values={}, from_run_id=_RUN, from_step_key="years/2"
    )
    store.create(_FROM_A_STEP, request, executor_id="e-1")
    store.record_steps(_FROM_A_STEP, [_build_succeeded_step()])

    # Act
    _run_on_a_connection(
        postgresql_url,
        lambda connection: connection.run_sync(_downgrade_to_the_revision_before_the_reuse),
    )

    # Assert
    assert read_postgresql(postgresql_url, _SELECT_REUSE_COLUMNS) == []
    assert read_postgresql(postgresql_url, "SELECT run_id FROM workflow_runs ORDER BY run_id") == [
        (_RUN,),
        (_FROM_A_STEP,),
    ]
    assert read_postgresql(postgresql_url, "SELECT run_id FROM workflow_steps ORDER BY run_id") == [
        (_RUN,),
        (_FROM_A_STEP,),
    ]


def test_the_downgrade_refuses_while_a_row_is_reused(postgresql_url: str) -> None:
    # Arrange
    _insert_run_and_step_before_the_reuse(postgresql_url)
    store = build_workflow_run_store(_build_storage(postgresql_url))
    request = WorkflowRunRequest(
        code_hash="abc", values={}, from_run_id=_RUN, from_step_key="years/2"
    )
    store.create(_FROM_A_STEP, request, executor_id="e-1")
    store.record_steps(_FROM_A_STEP, [_build_reused_step()])

    # Act, Assert
    with pytest.raises(NotImplementedError, match="while a row is reused"):
        _run_on_a_connection(
            postgresql_url,
            lambda connection: connection.run_sync(_downgrade_to_the_revision_before_the_reuse),
        )


def _build_succeeded_step() -> StepRecord:
    return StepRecord(
        step_key="years/1",
        status=StepStatus.SUCCEEDED,
        started_at=_STARTED,
        finished_at=_STARTED,
    )


def _build_reused_step() -> StepRecord:
    return StepRecord(
        step_key="years/1",
        status=StepStatus.REUSED,
        started_at=_STARTED,
        finished_at=_STARTED,
        reused_from_run_id=_RUN,
    )
