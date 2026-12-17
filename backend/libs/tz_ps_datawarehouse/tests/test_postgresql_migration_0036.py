"""Revision 0036 gives a version the list of features it requires, on PostgreSQL."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from pathlib import Path
from typing import Any

from alembic import command
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import (
    StorageConfig,
    WarehouseKind,
    build_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_models import (
    DimensionLabel,
    NetworkDimension,
    NetworkKey,
    NetworkModel,
    ProjectModel,
)
from tz_ps_testing.warehouses import build_warehouse_dependencies

_REVISION_BEFORE_THE_LIST = "0035"

_SELECT_THE_COLUMN = (
    "SELECT is_nullable FROM information_schema.columns "
    "WHERE table_name = 'version' AND column_name = 'requires'"
)


def _run_on_a_connection(url: str, work: Callable[[AsyncConnection], Any]) -> Any:
    async def run() -> Any:
        engine = create_async_engine(url, poolclass=NullPool)
        try:
            async with engine.begin() as connection:
                return await work(connection)
        finally:
            await engine.dispose()

    return asyncio.run(run())


def _migrate(url: str, move: Callable[..., None], revision: str) -> None:
    def run(connection: Connection) -> None:
        configuration = build_migration_config()
        configuration.attributes["connection"] = connection
        move(configuration, revision)

    _run_on_a_connection(url, lambda connection: connection.run_sync(run))


def _read_the_column(url: str) -> list[str]:
    async def read(connection: AsyncConnection) -> list[str]:
        return list((await connection.execute(text(_SELECT_THE_COLUMN))).scalars())

    found: list[str] = _run_on_a_connection(url, read)
    return found


def test_the_upgrade_adds_a_column_a_version_may_leave_empty(postgresql_url: str) -> None:
    # Arrange
    _migrate(postgresql_url, command.upgrade, _REVISION_BEFORE_THE_LIST)
    assert _read_the_column(postgresql_url) == []

    # Act
    _migrate(postgresql_url, command.upgrade, "0036")

    # Assert
    assert _read_the_column(postgresql_url) == ["YES"]


def test_the_downgrade_removes_the_column(postgresql_url: str) -> None:
    # Arrange
    _migrate(postgresql_url, command.upgrade, "0036")

    # Act
    _migrate(postgresql_url, command.downgrade, _REVISION_BEFORE_THE_LIST)

    # Assert
    assert _read_the_column(postgresql_url) == []


_KEY = NetworkKey(project="acme", name="baseline")

_SCENARIOS = NetworkDimension(
    name="scenario",
    labels=(DimensionLabel(key="low", name="Low"), DimensionLabel(key="high", name="High")),
    data={"weight": (0.4, 0.6)},
)


def _build_storage(url: str, root: Path) -> StorageConfig:
    return StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL,
        warehouse_settings=PostgresqlSettings(url=url),
        root_path=str(root),
    )


def test_a_version_saved_before_the_upgrade_reads_with_no_list(
    postgresql_url: str, tmp_path: Path
) -> None:
    # Arrange
    storage = _build_storage(postgresql_url, tmp_path)
    network = NetworkModel(project_name=_KEY.project, name=_KEY.name, framework_name="acme_fw")
    network.dimensions = (_SCENARIOS,)
    before = build_warehouse(build_warehouse_dependencies(storage))
    try:
        before.projects.create(ProjectModel(name=_KEY.project))
        before.networks.add(network, "create network")
        assert before.networks.get_document(_KEY).document["requires"] == ["dimensions"]
    finally:
        before.stop()
    _migrate(postgresql_url, command.downgrade, _REVISION_BEFORE_THE_LIST)

    # Act
    after = build_warehouse(build_warehouse_dependencies(storage))
    try:
        document = after.networks.get_document(_KEY).document
        read = after.networks.get_version(_KEY).network
    finally:
        after.stop()

    # Assert
    assert _read_the_column(postgresql_url) == ["YES"]
    assert "requires" not in document
    assert read.dimensions == (_SCENARIOS,)
