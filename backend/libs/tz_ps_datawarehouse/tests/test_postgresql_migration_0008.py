"""PostgreSQL revision 0008 keeps a run's warnings. A run from before reads as having
none."""

from __future__ import annotations

import asyncio

from alembic import command
from alembic.config import Config
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncEngine
from tz_ps_datawarehouse import PostgresqlLimits, StorageConfig, WarehouseKind, build_run_store
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import (
    build_engine,
    build_migration_config,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings

_REVISION_BEFORE_THE_WARNINGS = "0007"

_STORED = "run-stored-version"

_INSERT_STORED_VERSION_RUN = text(
    "INSERT INTO runs (run_id, input_kind, network_project, network_name, network_version_id, "
    "target_kind, solve_params_json, method, created_at, finished_at) VALUES (:run_id, "
    "'stored-version', 'acme', 'baseline', 'v1', 'new-version', '{}', 'optimize', now(), now())"
)


def _configure_on(connection: Connection) -> Config:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    return configuration


def _insert_run_at_0007(url: str) -> None:
    def upgrade_and_insert(connection: Connection) -> None:
        command.upgrade(_configure_on(connection), _REVISION_BEFORE_THE_WARNINGS)
        connection.execute(_INSERT_STORED_VERSION_RUN, {"run_id": _STORED})

    async def run() -> None:
        engine: AsyncEngine = build_engine(url, PostgresqlLimits())
        try:
            async with engine.begin() as connection:
                await connection.run_sync(upgrade_and_insert)
        finally:
            await engine.dispose()

    asyncio.run(run())


def test_a_run_from_before_reads_as_having_no_warnings(postgresql_url: str) -> None:
    # Arrange
    _insert_run_at_0007(postgresql_url)

    # Act
    store = build_run_store(
        StorageConfig(
            warehouse_kind=WarehouseKind.POSTGRESQL,
            warehouse_settings=PostgresqlSettings(url=postgresql_url),
        )
    )

    # Assert
    assert store.get(_STORED).warnings == ()
