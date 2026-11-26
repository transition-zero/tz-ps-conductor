"""Revision 0020 deletes the step outputs of a workflow run that nobody used on PostgreSQL,
as 0026 does on SQLite, and backfills the last use of each run that had already ended."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from alembic import command
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import build_migration_config

_REVISION_BEFORE_THE_SWEEP = "0019"

_THE_SWEEP = "0020"

_ENDED_RUN = "run-that-ended"

_LIVE_RUN = "run-that-is-live"

_END_OF_THE_ENDED_RUN = datetime(2020, 1, 1, tzinfo=UTC)

_INSERT_RUN = (
    "INSERT INTO workflow_runs (run_id, code_hash, values_json, steps_json, "
    "solve_params_json, status, created_at, started_at, finished_at) VALUES (:run_id, 'hash', "
    "'{}', '[]', '{}', :status, now(), now(), :finished_at)"
)

_SELECT_SWEEP_COLUMNS = (
    "SELECT column_name FROM information_schema.columns WHERE table_name = 'workflow_runs' "
    "AND column_name IN ('outputs_used_at', 'outputs_deleted_at')"
)

_SELECT_USES = "SELECT run_id, outputs_used_at FROM workflow_runs ORDER BY run_id"


def _run_on_a_connection(url: str, work: Callable[[AsyncConnection], Any]) -> None:
    async def run() -> None:
        engine = create_async_engine(url, poolclass=NullPool)
        try:
            async with engine.begin() as connection:
                await work(connection)
        finally:
            await engine.dispose()

    asyncio.run(run())


def _upgrade_to(revision: str) -> Callable[[Connection], None]:
    def upgrade(connection: Connection) -> None:
        configuration = build_migration_config()
        configuration.attributes["connection"] = connection
        command.upgrade(configuration, revision)

    return upgrade


def _downgrade_to_the_revision_before_the_sweep(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.downgrade(configuration, _REVISION_BEFORE_THE_SWEEP)


def _insert_the_runs_at_0019(url: str) -> None:
    async def insert(connection: AsyncConnection) -> None:
        await connection.run_sync(_upgrade_to(_REVISION_BEFORE_THE_SWEEP))
        await connection.execute(
            text(_INSERT_RUN),
            {"run_id": _ENDED_RUN, "status": "succeeded", "finished_at": _END_OF_THE_ENDED_RUN},
        )
        await connection.execute(
            text(_INSERT_RUN), {"run_id": _LIVE_RUN, "status": "running", "finished_at": None}
        )

    _run_on_a_connection(url, insert)


def _upgrade_to_the_sweep(url: str) -> None:
    _run_on_a_connection(url, lambda connection: connection.run_sync(_upgrade_to(_THE_SWEEP)))


def test_the_backfill_makes_the_end_of_an_ended_run_its_last_use(
    postgresql_url: str, read_postgresql: Callable[..., list[Any]]
) -> None:
    # Arrange
    _insert_the_runs_at_0019(postgresql_url)

    # Act
    _upgrade_to_the_sweep(postgresql_url)

    # Assert
    uses = dict(read_postgresql(postgresql_url, _SELECT_USES))
    assert uses[_ENDED_RUN] == _END_OF_THE_ENDED_RUN


def test_the_backfill_leaves_a_live_run_with_no_last_use(
    postgresql_url: str, read_postgresql: Callable[..., list[Any]]
) -> None:
    # Arrange
    _insert_the_runs_at_0019(postgresql_url)

    # Act
    _upgrade_to_the_sweep(postgresql_url)

    # Assert
    uses = dict(read_postgresql(postgresql_url, _SELECT_USES))
    assert uses[_LIVE_RUN] is None


def test_the_downgrade_removes_the_sweep_columns_and_keeps_the_runs(
    postgresql_url: str, read_postgresql: Callable[..., list[Any]]
) -> None:
    # Arrange
    _insert_the_runs_at_0019(postgresql_url)
    _upgrade_to_the_sweep(postgresql_url)

    # Act
    _run_on_a_connection(
        postgresql_url,
        lambda connection: connection.run_sync(_downgrade_to_the_revision_before_the_sweep),
    )

    # Assert
    assert read_postgresql(postgresql_url, _SELECT_SWEEP_COLUMNS) == []
    assert sorted(read_postgresql(postgresql_url, "SELECT run_id FROM workflow_runs")) == sorted(
        [(_ENDED_RUN,), (_LIVE_RUN,)]
    )
