"""PostgreSQL revision 0007 records the method a run runs. A run from before ran its
framework's default method."""

from __future__ import annotations

import asyncio
from typing import Any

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

_REVISION_BEFORE_THE_METHOD = "0006"

_STORED = "run-stored-version"

_CALLIOPE_HANDOVER = "run-calliope-handover"

_INSERT_STORED_VERSION_RUN = text(
    "INSERT INTO runs (run_id, input_kind, network_project, network_name, network_version_id, "
    "target_kind, solve_params_json, created_at) VALUES (:run_id, 'stored-version', 'acme', "
    "'baseline', 'v1', 'new-version', '{}', now())"
)

_INSERT_HANDOVER_RUN = text(
    "INSERT INTO runs (run_id, input_kind, input_framework, input_topology_key, "
    "input_series_key, target_kind, target_topology_key, target_series_key, "
    "solve_params_json, created_at) VALUES (:run_id, 'handover', 'calliope', "
    "'in/topology.json', 'in/series.parquet', 'handover', 'out/topology.json', "
    "'out/series.parquet', '{}', now())"
)


def _configure_on(connection: Connection) -> Config:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    return configuration


def _insert_runs_at_0006(url: str) -> None:
    def upgrade_and_insert(connection: Connection) -> None:
        command.upgrade(_configure_on(connection), _REVISION_BEFORE_THE_METHOD)
        connection.execute(_INSERT_STORED_VERSION_RUN, {"run_id": _STORED})
        connection.execute(_INSERT_HANDOVER_RUN, {"run_id": _CALLIOPE_HANDOVER})

    async def run() -> Any:
        engine: AsyncEngine = build_engine(url, PostgresqlLimits())
        try:
            async with engine.begin() as connection:
                await connection.run_sync(upgrade_and_insert)
        finally:
            await engine.dispose()

    asyncio.run(run())


def test_the_runs_from_before_read_as_their_framework_s_default_method(
    postgresql_url: str,
) -> None:
    # Arrange
    _insert_runs_at_0006(postgresql_url)

    # Act
    store = build_run_store(
        StorageConfig(
            warehouse_kind=WarehouseKind.POSTGRESQL,
            warehouse_settings=PostgresqlSettings(url=postgresql_url),
        )
    )

    # Assert
    assert (store.get(_STORED).method, store.get(_CALLIOPE_HANDOVER).method) == (
        "optimize",
        "plan",
    )
