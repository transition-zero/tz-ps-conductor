"""Revision 0012 gives a network the time of its current version, and each save keeps it."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Iterator
from datetime import datetime
from typing import Any

import pytest
from alembic import command
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import (
    NetworkWarehouse,
    ProjectWarehouse,
    SolveResult,
    StorageConfig,
    WarehouseKind,
    build_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_models import (
    ComponentModel,
    NetworkKey,
    NetworkModel,
    ProjectModel,
    RunAttempt,
    VersionId,
)
from tz_ps_models.types import NetworkStatus
from tz_ps_testing.warehouses import build_warehouse_dependencies

_REVISION_BEFORE_THE_COLUMN = "0011"

_PROJECT = "acme"
_NETWORK = "baseline"
_KEY = NetworkKey(project=_PROJECT, name=_NETWORK)
_RUN = "run-1"

_THIRD_OF_JANUARY = "2026-01-03T00:00:00+00:00"
_FIRST_OF_JANUARY = "2026-01-01T00:00:00+00:00"
_SECOND_OF_JANUARY = "2026-01-02T00:00:00+00:00"

_INSERT_NETWORK_AT_0011 = """
INSERT INTO network (project_id, name, created_at, current_version_number, last_version_number)
SELECT project_id, 'baseline', '2026-01-01T00:00:00+00:00', 2, 3 FROM project WHERE name = ''
"""

_INSERT_KEYFRAME_AT_0011 = (
    "INSERT INTO keyframe (network_id, version_number) "
    "SELECT network_id, 1 FROM network WHERE name = 'baseline'"
)

_INSERT_VERSION_AT_0011 = """
INSERT INTO version (
    network_id, version_number, ancestors, title, created_at, last_accessed_at, status,
    framework_name, network_description, metadata, timesteps, constraints, derived_values,
    keyframe_id, changes_since_keyframe
)
SELECT network_id, :number, ARRAY[1], 'title', :created_at, now(), 'valid',
    'pypsa', '', '{}', ARRAY[]::text[], '[]', '{}',
    (SELECT keyframe_id FROM keyframe), 0
FROM network WHERE name = 'baseline'
"""

_SELECT_CURRENT_CREATED_AT = "SELECT current_created_at FROM network WHERE name = 'baseline'"

_HIDE_THE_NETWORK_AND_REMOVE_ITS_VERSIONS = (
    "UPDATE network SET project_id = NULL WHERE name = 'baseline'",
    "DELETE FROM version",
)

_SELECT_CURRENT_VERSION_CREATED_AT = (
    "SELECT version.created_at FROM network JOIN version "
    "ON version.network_id = network.network_id "
    "AND version.version_number = network.current_version_number"
)

_SELECT_COLUMN = (
    "SELECT column_name FROM information_schema.columns "
    "WHERE table_name = 'network' AND column_name = 'current_created_at'"
)


_INDEX_NAMES = (
    "ix_network_current_created_at",
    "ix_network_project_current_created_at",
    "ix_network_project_name_c",
    "ix_project_sort_name_c",
)

_SELECT_INDEX_DEFINITIONS = (
    "SELECT indexname, indexdef FROM pg_indexes WHERE indexname = ANY(:names) ORDER BY indexname"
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


def _upgrade_to_the_revision_before_the_column(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.upgrade(configuration, _REVISION_BEFORE_THE_COLUMN)


def _downgrade_to_the_revision_before_the_column(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.downgrade(configuration, _REVISION_BEFORE_THE_COLUMN)


def _insert_a_network_whose_current_version_is_the_second_of_three(url: str) -> None:
    async def insert(connection: AsyncConnection) -> None:
        await connection.run_sync(_upgrade_to_the_revision_before_the_column)
        await connection.execute(text(_INSERT_NETWORK_AT_0011))
        await connection.execute(text(_INSERT_KEYFRAME_AT_0011))
        for number, created_at in enumerate(
            (_FIRST_OF_JANUARY, _SECOND_OF_JANUARY, _THIRD_OF_JANUARY), start=1
        ):
            await connection.execute(
                text(_INSERT_VERSION_AT_0011),
                {"number": number, "created_at": datetime.fromisoformat(created_at)},
            )

    _run_on_a_connection(url, insert)


def _build_storage(url: str) -> StorageConfig:
    return StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_settings=PostgresqlSettings(url=url)
    )


def _build_network() -> NetworkModel:
    return NetworkModel(project_name=_PROJECT, name=_NETWORK, framework_name="pypsa")


@pytest.fixture()
def warehouses(
    postgresql_url: str, record_postgresql_run: Callable[[str], None]
) -> Iterator[tuple[ProjectWarehouse, NetworkWarehouse]]:
    warehouse = build_warehouse(build_warehouse_dependencies(_build_storage(postgresql_url)))
    record_postgresql_run(_RUN)
    warehouse.projects.create(ProjectModel(name=_PROJECT))
    yield warehouse.projects, warehouse.networks
    warehouse.stop()


def _read_the_current_pair(url: str, read_postgresql: Callable[..., list[Any]]) -> tuple[Any, Any]:
    [(stored,)] = read_postgresql(url, "SELECT current_created_at FROM network")
    [(version,)] = read_postgresql(url, _SELECT_CURRENT_VERSION_CREATED_AT)
    return stored, version


def test_0012_backfills_each_network_from_its_current_version(
    postgresql_url: str, read_postgresql: Callable[..., list[Any]]
) -> None:
    # Arrange
    _insert_a_network_whose_current_version_is_the_second_of_three(postgresql_url)

    # Act
    build_warehouse(build_warehouse_dependencies(_build_storage(postgresql_url))).stop()

    # Assert
    [(stored,)] = read_postgresql(postgresql_url, _SELECT_CURRENT_CREATED_AT)
    assert stored == datetime.fromisoformat(_SECOND_OF_JANUARY)


def test_0012_dates_a_hidden_network_the_cleanup_left_without_versions_by_its_creation(
    postgresql_url: str, read_postgresql: Callable[..., list[Any]]
) -> None:
    # Arrange
    _insert_a_network_whose_current_version_is_the_second_of_three(postgresql_url)

    async def remove_the_versions(connection: AsyncConnection) -> None:
        for statement in _HIDE_THE_NETWORK_AND_REMOVE_ITS_VERSIONS:
            await connection.execute(text(statement))

    _run_on_a_connection(postgresql_url, remove_the_versions)

    # Act
    build_warehouse(build_warehouse_dependencies(_build_storage(postgresql_url))).stop()

    # Assert
    [(stored,)] = read_postgresql(postgresql_url, _SELECT_CURRENT_CREATED_AT)
    assert stored == datetime.fromisoformat(_FIRST_OF_JANUARY)


def test_a_save_moves_current_created_at(
    postgresql_url: str,
    read_postgresql: Callable[..., list[Any]],
    warehouses: tuple[ProjectWarehouse, NetworkWarehouse],
) -> None:
    # Arrange
    _, networks = warehouses
    first = networks.add(_build_network(), "create network").version_id
    [(created_with,)] = read_postgresql(postgresql_url, "SELECT current_created_at FROM network")
    stored = networks.get_version(_KEY).network
    stored.add_or_replace(ComponentModel(component_type="Bus", name="zone_a"))

    # Act
    networks.update(_KEY, stored, "add zone_a", parent_version_id=first, expected_version_id=first)

    # Assert
    moved, current = _read_the_current_pair(postgresql_url, read_postgresql)
    assert (moved, moved > created_with) == (current, True)


def test_a_first_version_sets_current_created_at(
    postgresql_url: str,
    read_postgresql: Callable[..., list[Any]],
    warehouses: tuple[ProjectWarehouse, NetworkWarehouse],
) -> None:
    # Arrange
    _, networks = warehouses

    # Act
    networks.add(_build_network(), "create network")

    # Assert
    stored, current = _read_the_current_pair(postgresql_url, read_postgresql)
    assert stored == current


def test_a_run_version_that_loses_its_race_leaves_current_created_at(
    postgresql_url: str,
    read_postgresql: Callable[..., list[Any]],
    warehouses: tuple[ProjectWarehouse, NetworkWarehouse],
) -> None:
    # Arrange
    _, networks = warehouses
    first: VersionId = networks.add(_build_network(), "create network").version_id
    stored = networks.get_version(_KEY).network
    stored.add_or_replace(ComponentModel(component_type="Bus", name="zone_a"))
    networks.update(_KEY, stored, "add zone_a", parent_version_id=first, expected_version_id=first)
    [(before,)] = read_postgresql(postgresql_url, "SELECT current_created_at FROM network")

    # Act
    networks.update(
        _KEY,
        SolveResult(RunAttempt(run_id=_RUN, attempt_id="attempt-1")),
        "run output",
        status=NetworkStatus.FAILED,
        parent_version_id=first,
    )

    # Assert
    stored_after, current = _read_the_current_pair(postgresql_url, read_postgresql)
    assert (stored_after, stored_after == before) == (current, True)


def test_0012_creates_the_four_indexes_with_their_collation_and_expression(
    postgresql_url: str, read_postgresql: Callable[..., list[Any]]
) -> None:
    # Arrange
    build_warehouse(build_warehouse_dependencies(_build_storage(postgresql_url))).stop()

    # Act
    rows = read_postgresql(postgresql_url, _SELECT_INDEX_DEFINITIONS, {"names": list(_INDEX_NAMES)})

    # Assert
    definitions = dict(rows)
    assert sorted(definitions) == sorted(_INDEX_NAMES)
    assert 'COLLATE "C"' in definitions["ix_network_project_name_c"]
    assert 'COLLATE "C"' in definitions["ix_project_sort_name_c"]
    assert "CASE" in definitions["ix_project_sort_name_c"]
    assert "'_unassigned'" in definitions["ix_project_sort_name_c"]


def test_0012_downgrade_drops_the_column(
    postgresql_url: str, read_postgresql: Callable[..., list[Any]]
) -> None:
    # Arrange
    _insert_a_network_whose_current_version_is_the_second_of_three(postgresql_url)
    build_warehouse(build_warehouse_dependencies(_build_storage(postgresql_url))).stop()

    # Act
    _run_on_a_connection(
        postgresql_url,
        lambda connection: connection.run_sync(_downgrade_to_the_revision_before_the_column),
    )

    # Assert
    assert read_postgresql(postgresql_url, _SELECT_COLUMN) == []
    assert (
        read_postgresql(postgresql_url, _SELECT_INDEX_DEFINITIONS, {"names": list(_INDEX_NAMES)})
        == []
    )
    assert read_postgresql(postgresql_url, "SELECT name FROM network") == [("baseline",)]
