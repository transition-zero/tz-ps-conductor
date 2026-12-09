"""Revision 0024 records a failed export's problems on PostgreSQL, as 0030 does on
SQLite."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any

from alembic import command
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import StorageConfig, WarehouseKind, build_export_store
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings

_REVISION_BEFORE_THE_PROBLEMS = "0023"

_EXPORT = "export-before"

_INSERT_FAILED_EXPORT = """
INSERT INTO exports (
    export_id, project, network_name, version_id, framework, format, file_name, status,
    created_at, failure_reason, failure_detail
) VALUES (
    :export_id, 'acme', 'iberia', 'v3', 'Calliope', 'calliope-netcdf', 'iberia.nc', 'failed',
    now(), 'network-file-unwritable', 'the writer refused the network'
)
"""

_SELECT_PROBLEMS_COLUMN = (
    "SELECT column_name FROM information_schema.columns WHERE table_name = 'exports' "
    "AND column_name = 'problems'"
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


def _upgrade_to_the_revision_before_the_problems(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.upgrade(configuration, _REVISION_BEFORE_THE_PROBLEMS)


def _downgrade_to_the_revision_before_the_problems(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.downgrade(configuration, _REVISION_BEFORE_THE_PROBLEMS)


def _insert_a_failed_export_at_0023(url: str) -> None:
    async def insert(connection: AsyncConnection) -> None:
        await connection.run_sync(_upgrade_to_the_revision_before_the_problems)
        await connection.execute(text(_INSERT_FAILED_EXPORT), {"export_id": _EXPORT})

    _run_on_a_connection(url, insert)


def _build_storage(url: str) -> StorageConfig:
    return StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_settings=PostgresqlSettings(url=url)
    )


def test_a_failed_export_from_before_reads_back_with_no_problems(postgresql_url: str) -> None:
    # Arrange
    _insert_a_failed_export_at_0023(postgresql_url)

    # Act
    exported = build_export_store(_build_storage(postgresql_url)).get(_EXPORT)

    # Assert
    assert exported.outcome is not None
    assert (exported.outcome.problems, exported.outcome.detail) == (
        (),
        "the writer refused the network",
    )


def test_the_downgrade_removes_the_problems_and_keeps_the_exports(
    postgresql_url: str, read_postgresql: Callable[..., list[Any]]
) -> None:
    # Arrange
    _insert_a_failed_export_at_0023(postgresql_url)
    build_export_store(_build_storage(postgresql_url))

    # Act
    _run_on_a_connection(
        postgresql_url,
        lambda connection: connection.run_sync(_downgrade_to_the_revision_before_the_problems),
    )

    # Assert
    assert read_postgresql(postgresql_url, _SELECT_PROBLEMS_COLUMN) == []
    assert read_postgresql(postgresql_url, "SELECT export_id FROM exports") == [(_EXPORT,)]
