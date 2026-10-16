"""Only the migrations create and change the PostgreSQL schema, so they have to agree with
the tables the adapters query."""

from __future__ import annotations

import asyncio
import re
from pathlib import Path
from typing import Any

import pytest
import tz_ps_datawarehouse
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import Connection, inspect, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine
from tz_ps_datawarehouse import PostgresqlLimits, StorageConfig, WarehouseKind, build_run_store
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import (
    MIGRATION_LOCK_KEY,
    build_engine,
    migrate_to_head,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import METADATA

SPINE_TABLES = {"project", "project_alias", "network", "version"}
LINEAGE_TABLES = {"component", "component_removal", "value", "value_removal"}
SNAPSHOT_TABLES = {"snapshot", "snapshot_component", "snapshot_value"}
STAGING_TABLES = {"staging_value"}
RUN_STORE_TABLES = {"runs", "jobs", "run_log_lines", "run_log_restarts"}
ALEMBIC_VERSION = "alembic_version"
EVERY_TABLE = (
    SPINE_TABLES
    | LINEAGE_TABLES
    | SNAPSHOT_TABLES
    | STAGING_TABLES
    | RUN_STORE_TABLES
    | {ALEMBIC_VERSION}
)
_BLOCKED_SECONDS = 0.5
"""How long a blocked migration is watched to prove it blocked."""
CREATE_ALL_CALL = re.compile(r"\.create_all\(")


def _run_on_the_database(url: str, work: Any) -> Any:
    async def run() -> Any:
        engine = build_engine(url, PostgresqlLimits())
        try:
            return await work(engine)
        finally:
            await engine.dispose()

    return asyncio.run(run())


async def _read_table_names(engine: AsyncEngine) -> set[str]:
    async with engine.connect() as connection:
        names: list[str] = await connection.run_sync(lambda sync: inspect(sync).get_table_names())
    return set(names)


def _list_tables(url: str) -> set[str]:
    tables: set[str] = _run_on_the_database(url, _read_table_names)
    return tables


def test_migrate_takes_a_fresh_database_from_no_tables_to_every_table(
    postgresql_url: str,
) -> None:
    # Arrange
    before = _list_tables(postgresql_url)

    # Act
    migrate_to_head(postgresql_url, PostgresqlLimits())

    # Assert
    assert before == set()
    assert _list_tables(postgresql_url) == EVERY_TABLE


def _compare_with_the_schema(connection: Connection) -> list[Any]:
    return list(compare_metadata(MigrationContext.configure(connection), METADATA))


async def _read_the_difference(engine: AsyncEngine) -> list[Any]:
    async with engine.connect() as connection:
        difference: list[Any] = await connection.run_sync(_compare_with_the_schema)
    return difference


def test_migrating_to_head_leaves_nothing_for_autogenerate_to_do(postgresql_url: str) -> None:
    """A column added to postgresql/_schema.py without a revision fails here."""
    # Arrange
    migrate_to_head(postgresql_url, PostgresqlLimits())

    # Act
    difference = _run_on_the_database(postgresql_url, _read_the_difference)

    # Assert
    assert difference == []


async def _count_version_rows(engine: AsyncEngine) -> int:
    async with engine.connect() as connection:
        count = (await connection.execute(text(f"SELECT count(*) FROM {ALEMBIC_VERSION}"))).scalar()
    return int(count or 0)


def test_migrating_twice_is_a_no_op(postgresql_url: str) -> None:
    # Arrange
    migrate_to_head(postgresql_url, PostgresqlLimits())

    # Act
    migrate_to_head(postgresql_url, PostgresqlLimits())

    # Assert
    assert _list_tables(postgresql_url) == EVERY_TABLE
    assert _run_on_the_database(postgresql_url, _count_version_rows) == 1


def test_the_run_store_migrates_a_fresh_database_with_the_warehouse_under_one_version_table(
    postgresql_url: str,
) -> None:
    # Act
    build_run_store(
        StorageConfig(warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_url=postgresql_url)
    )

    # Assert
    assert _list_tables(postgresql_url) == EVERY_TABLE
    assert _run_on_the_database(postgresql_url, _count_version_rows) == 1


async def _migrate_while_the_lock_is_held(url: str) -> bool:
    holder = build_engine(url, PostgresqlLimits())
    try:
        async with holder.begin() as connection:
            await connection.execute(
                text("SELECT pg_advisory_xact_lock(:key)"), {"key": MIGRATION_LOCK_KEY}
            )
            migration = asyncio.create_task(
                asyncio.to_thread(migrate_to_head, url, PostgresqlLimits())
            )
            await asyncio.sleep(_BLOCKED_SECONDS)
            has_waited = not migration.done()
        await migration
        return has_waited
    finally:
        await holder.dispose()


def test_a_migration_waits_while_another_process_migrates(postgresql_url: str) -> None:
    """Processes that start together on one empty database must apply each revision once."""
    # Act
    has_waited = asyncio.run(_migrate_while_the_lock_is_held(postgresql_url))

    # Assert
    assert has_waited
    assert _list_tables(postgresql_url) == EVERY_TABLE


def test_no_module_of_the_package_creates_tables_outside_a_migration() -> None:
    # Arrange
    package = Path(tz_ps_datawarehouse.__file__).parent

    # Act
    creating = [
        path.name
        for path in package.rglob("*.py")
        if CREATE_ALL_CALL.search(path.read_text("utf-8"))
    ]

    # Assert
    assert creating == []


async def _create_network_with_keyframe(connection: Any, name: str) -> tuple[int, int]:
    network_id = (
        await connection.execute(
            text(
                "INSERT INTO network (project_id, name, created_at, last_version_number)"
                " SELECT project_id, :name, now(), 1 FROM project WHERE name = ''"
                " RETURNING network_id"
            ),
            {"name": name},
        )
    ).scalar_one()
    snapshot_id = (
        await connection.execute(
            text(
                "INSERT INTO snapshot (network_id, version_number)"
                " VALUES (:network_id, 1) RETURNING snapshot_id"
            ),
            {"network_id": network_id},
        )
    ).scalar_one()
    await connection.execute(
        text(
            "INSERT INTO version (network_id, version_number, ancestors, keyframe_snapshot_id,"
            " changes_since_keyframe, title, created_at, last_accessed_at, status,"
            " framework_name, network_description, metadata, timesteps)"
            " VALUES (:network_id, 1, '{1}', :snapshot_id, 0, 'create network', now(), now(),"
            " 'not_run', 'pypsa', '', '{}', '{}')"
        ),
        {"network_id": network_id, "snapshot_id": snapshot_id},
    )
    return int(network_id), int(snapshot_id)


async def _point_north_at_the_keyframe_of(engine: AsyncEngine, owner: str) -> None:
    async with engine.begin() as connection:
        north, north_snapshot = await _create_network_with_keyframe(connection, "north")
        _, south_snapshot = await _create_network_with_keyframe(connection, "south")
        snapshot_id = north_snapshot if owner == "north" else south_snapshot
        await connection.execute(
            text("UPDATE version SET keyframe_snapshot_id = :snapshot WHERE network_id = :id"),
            {"snapshot": snapshot_id, "id": north},
        )


def test_a_version_may_point_at_a_keyframe_of_its_own_network(postgresql_url: str) -> None:
    # Arrange
    migrate_to_head(postgresql_url, PostgresqlLimits())

    # Act
    _run_on_the_database(
        postgresql_url, lambda engine: _point_north_at_the_keyframe_of(engine, "north")
    )


def test_a_version_may_not_point_at_a_keyframe_of_another_network(postgresql_url: str) -> None:
    # Arrange
    migrate_to_head(postgresql_url, PostgresqlLimits())

    # Act / Assert
    with pytest.raises(IntegrityError, match="fk_version_keyframe_snapshot_id_network_id"):
        _run_on_the_database(
            postgresql_url, lambda engine: _point_north_at_the_keyframe_of(engine, "south")
        )
