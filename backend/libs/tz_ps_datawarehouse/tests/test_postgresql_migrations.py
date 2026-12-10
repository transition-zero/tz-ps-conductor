"""Only the migrations create and change the PostgreSQL schema, so they have to agree with
the tables the adapters query."""

from __future__ import annotations

import asyncio
import re
from collections.abc import Callable
from pathlib import Path
from typing import Any, NamedTuple

import pytest
import tz_ps_datawarehouse
from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.migration import MigrationContext
from sqlalchemy import CheckConstraint, Connection, insert, inspect, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine
from tz_ps_datawarehouse import PostgresqlLimits, StorageConfig, WarehouseKind, build_run_store
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import (
    MIGRATION_LOCK_KEY,
    build_engine,
    build_migration_config,
    migrate_to_head,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import METADATA, VALUE
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings

SPINE_TABLES = {"project", "project_alias", "network", "version"}
LINEAGE_TABLES = {"component", "component_removal", "value", "value_removal"}
KEYFRAME_TABLES = {"keyframe", "keyframe_component", "keyframe_value"}
STAGING_TABLES = {"staging_value"}
RUN_STORE_TABLES = {"runs", "jobs", "run_log_lines", "run_log_restarts"}
IMPORT_STORE_TABLES = {"imports"}
EXPORT_STORE_TABLES = {"exports"}
WORKFLOW_RUN_STORE_TABLES = {
    "workflow_runs",
    "workflow_steps",
    "executor_heartbeats",
    "workflow_run_saves",
}
WORKFLOW_TABLES = {"workflow", "workflow_version"}
VIEW_TABLES = {"network_views"}
QUERY_ANSWER_TABLES = {"version_query_answer"}
ALEMBIC_VERSION = "alembic_version"
EVERY_TABLE = (
    SPINE_TABLES
    | LINEAGE_TABLES
    | KEYFRAME_TABLES
    | STAGING_TABLES
    | RUN_STORE_TABLES
    | IMPORT_STORE_TABLES
    | EXPORT_STORE_TABLES
    | WORKFLOW_RUN_STORE_TABLES
    | WORKFLOW_TABLES
    | VIEW_TABLES
    | QUERY_ANSWER_TABLES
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


COLLATED_INDEXES = {
    "ix_network_project_name_c",
    "ix_project_sort_name_c",
    "ix_workflow_project_name_c",
}
"""Alembic cannot compare an index on a COLLATE expression."""


def _is_compared(item: Any, name: str | None, type_: str, is_reflected: bool, _: Any) -> bool:
    return not (type_ == "index" and name in COLLATED_INDEXES)


def _compare_with_the_schema(connection: Connection) -> list[Any]:
    context = MigrationContext.configure(connection, opts={"include_object": _is_compared})
    return list(compare_metadata(context, METADATA))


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
        StorageConfig(
            warehouse_kind=WarehouseKind.POSTGRESQL,
            warehouse_settings=PostgresqlSettings(url=postgresql_url),
        )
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


def _run_alembic(url: str, step: Callable[[Config], None]) -> None:
    async def run(engine: AsyncEngine) -> None:
        async with engine.begin() as connection:
            await connection.run_sync(lambda sync: step(_configure_on(sync)))

    _run_on_the_database(url, run)


def _configure_on(connection: Connection) -> Config:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    return configuration


def test_a_downgrade_to_base_drops_every_table_it_created(postgresql_url: str) -> None:
    # Arrange
    migrate_to_head(postgresql_url, PostgresqlLimits())

    # Act
    _run_alembic(postgresql_url, lambda configuration: command.downgrade(configuration, "base"))

    # Assert
    assert _list_tables(postgresql_url) == {ALEMBIC_VERSION}


_UNVALIDATED_CONSTRAINTS = text(
    "SELECT conname FROM pg_constraint"
    " WHERE connamespace = 'public'::regnamespace AND NOT convalidated"
)


async def _list_unvalidated_constraints(engine: AsyncEngine) -> list[str]:
    async with engine.connect() as connection:
        return list((await connection.execute(_UNVALIDATED_CONSTRAINTS)).scalars())


def test_every_constraint_holds_for_every_row(postgresql_url: str) -> None:
    # Arrange
    migrate_to_head(postgresql_url, PostgresqlLimits())

    # Act
    unvalidated = _run_on_the_database(postgresql_url, _list_unvalidated_constraints)

    # Assert
    assert unvalidated == []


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


_INSERT_NETWORK = text(
    "INSERT INTO network (project_id, name, created_at, current_version_number,"
    " last_version_number, current_created_at)"
    " SELECT project_id, :name, now(), 1, 1, now() FROM project WHERE name = ''"
    " RETURNING network_id"
)
_INSERT_KEYFRAME = text(
    "INSERT INTO keyframe (network_id, version_number) VALUES (:network_id, :number)"
    " RETURNING keyframe_id"
)
_INSERT_VERSION = text(
    "INSERT INTO version (network_id, version_number, parent_version_number, ancestors,"
    " keyframe_id, changes_since_keyframe, title, created_at, last_accessed_at,"
    " status, framework_name, network_description, metadata, timesteps, constraints,"
    " derived_values)"
    " VALUES (:network_id, :number, :parent, :ancestors, :keyframe_id, 0, 'save', now(),"
    " now(), 'not_run', 'pypsa', '', '{}', '{}', '[]', '[]')"
)


async def _create_network_with_keyframe(connection: Any, name: str) -> tuple[int, int]:
    network_id = (await connection.execute(_INSERT_NETWORK, {"name": name})).scalar_one()
    keyframe_id = await _create_version_with_keyframe(connection, network_id, [1])
    return int(network_id), keyframe_id


async def _create_version_with_keyframe(
    connection: Any, network_id: int, ancestors: list[int]
) -> int:
    """The keyframe goes in first, as a first version's does."""
    number, *older = ancestors
    keyframe = {"network_id": network_id, "number": number}
    keyframe_id = (await connection.execute(_INSERT_KEYFRAME, keyframe)).scalar_one()
    version = keyframe | {"parent": next(iter(older), None), "ancestors": ancestors}
    await connection.execute(_INSERT_VERSION, version | {"keyframe_id": keyframe_id})
    return int(keyframe_id)


class _Keyframe(NamedTuple):
    network_id: int
    keyframe_id: int


async def _add_network(engine: AsyncEngine, name: str) -> _Keyframe:
    async with engine.begin() as connection:
        network_id, keyframe_id = await _create_network_with_keyframe(connection, name)
    return _Keyframe(network_id, keyframe_id)


async def _read_keyframe_pointer(engine: AsyncEngine, network_id: int) -> int:
    statement = text("SELECT keyframe_id FROM version WHERE network_id = :id")
    async with engine.connect() as connection:
        keyframe_id = (await connection.execute(statement, {"id": network_id})).scalar_one()
    return int(keyframe_id)


async def _point_at_keyframe(engine: AsyncEngine, network_id: int, keyframe_id: int) -> None:
    async with engine.begin() as connection:
        await connection.execute(
            text("UPDATE version SET keyframe_id = :keyframe WHERE network_id = :id"),
            {"keyframe": keyframe_id, "id": network_id},
        )


def test_a_version_may_point_at_a_keyframe_of_its_own_network(postgresql_url: str) -> None:
    # Arrange
    migrate_to_head(postgresql_url, PostgresqlLimits())

    # Act
    north = _run_on_the_database(postgresql_url, lambda engine: _add_network(engine, "north"))

    # Assert
    pointer = _run_on_the_database(
        postgresql_url, lambda engine: _read_keyframe_pointer(engine, north.network_id)
    )
    assert pointer == north.keyframe_id


def test_a_version_may_not_point_at_a_keyframe_of_another_network(postgresql_url: str) -> None:
    # Arrange
    migrate_to_head(postgresql_url, PostgresqlLimits())
    north = _run_on_the_database(postgresql_url, lambda engine: _add_network(engine, "north"))
    south = _run_on_the_database(postgresql_url, lambda engine: _add_network(engine, "south"))

    # Act / Assert
    with pytest.raises(IntegrityError, match="fk_version_keyframe_id_network_id"):
        _run_on_the_database(
            postgresql_url,
            lambda engine: _point_at_keyframe(engine, north.network_id, south.keyframe_id),
        )


async def _create_keyframe(engine: AsyncEngine, network_id: int, version_number: int) -> None:
    async with engine.begin() as connection:
        await connection.execute(
            _INSERT_KEYFRAME, {"network_id": network_id, "number": version_number}
        )


def test_a_version_has_at_most_one_keyframe(postgresql_url: str) -> None:
    # Arrange
    migrate_to_head(postgresql_url, PostgresqlLimits())
    north = _run_on_the_database(postgresql_url, lambda engine: _add_network(engine, "north"))

    # Act / Assert
    with pytest.raises(IntegrityError, match="uq_keyframe_network_id_version_number"):
        _run_on_the_database(
            postgresql_url, lambda engine: _create_keyframe(engine, north.network_id, 1)
        )


def test_a_keyframe_names_a_version_that_exists(postgresql_url: str) -> None:
    # Arrange
    migrate_to_head(postgresql_url, PostgresqlLimits())
    north = _run_on_the_database(postgresql_url, lambda engine: _add_network(engine, "north"))

    # Act / Assert
    with pytest.raises(IntegrityError, match="fk_keyframe_network_id_version_number"):
        _run_on_the_database(
            postgresql_url, lambda engine: _create_keyframe(engine, north.network_id, 999)
        )


async def _add_second_version(engine: AsyncEngine, network_id: int) -> None:
    async with engine.begin() as connection:
        await _create_version_with_keyframe(connection, network_id, [2, 1])


async def _delete_version(engine: AsyncEngine, network_id: int, version_number: int) -> None:
    async with engine.begin() as connection:
        await connection.execute(
            text("DELETE FROM version WHERE network_id = :id AND version_number = :number"),
            {"id": network_id, "number": version_number},
        )


async def _list_keyframe_versions(engine: AsyncEngine, network_id: int) -> list[int]:
    statement = text(
        "SELECT version_number FROM keyframe WHERE network_id = :id ORDER BY version_number"
    )
    async with engine.connect() as connection:
        numbers = (await connection.execute(statement, {"id": network_id})).scalars()
        return [int(number) for number in numbers]


def test_deleting_a_version_deletes_its_keyframe(postgresql_url: str) -> None:
    # Arrange
    migrate_to_head(postgresql_url, PostgresqlLimits())
    north = _run_on_the_database(postgresql_url, lambda engine: _add_network(engine, "north"))
    _run_on_the_database(
        postgresql_url, lambda engine: _add_second_version(engine, north.network_id)
    )

    # Act
    _run_on_the_database(
        postgresql_url, lambda engine: _delete_version(engine, north.network_id, 2)
    )

    # Assert
    keyframes = _run_on_the_database(
        postgresql_url, lambda engine: _list_keyframe_versions(engine, north.network_id)
    )
    assert keyframes == [1]


_ACCEPTED_VALUES: dict[str, dict[str, Any]] = {
    "a number": {"value_kind": "scalar", "number_value": 500.0},
    "an integer": {"value_kind": "scalar", "number_value": 500.0, "integer_value": 500},
    "a text": {"value_kind": "scalar", "text_value": "gas"},
    "a boolean": {"value_kind": "scalar", "boolean_value": True},
    "a constant": {"value_kind": "constant", "number_value": 0.5},
    "a curve": {"value_kind": "curve", "curve_x": [0.0, 1.0], "values": [0.0, 0.6]},
    "a series": {"value_kind": "series", "values": [1.0, 2.0], "length": 2},
}
_REFUSED_VALUES: dict[str, dict[str, Any]] = {
    "an unknown kind": {"value_kind": "matrix", "number_value": 1.0},
    "a scalar with no value": {"value_kind": "scalar"},
    "a scalar with two values": {"value_kind": "scalar", "number_value": 1.0, "text_value": "a"},
    "an integer beside a text": {"value_kind": "scalar", "text_value": "a", "integer_value": 5},
    "a scalar with a series": {"value_kind": "scalar", "number_value": 1.0, "values": [1.0]},
    "a constant beside a text": {"value_kind": "constant", "number_value": 1.0, "text_value": "a"},
    "a curve with no breakpoints": {"value_kind": "curve", "values": [0.0]},
    "a curve beside a number": {
        "value_kind": "curve",
        "number_value": 1.0,
        "curve_x": [0.0],
        "values": [0.0],
    },
    "a series with no values": {"value_kind": "series"},
    "a series with breakpoints": {
        "value_kind": "series",
        "curve_x": [0.0],
        "values": [1.0],
        "length": 1,
    },
}
_REFUSED_LENGTHS: dict[str, dict[str, Any]] = {
    "a series with no length": {"value_kind": "series", "values": [1.0, 2.0]},
    "a series with another length": {"value_kind": "series", "values": [1.0, 2.0], "length": 3},
    "a curve with a length": {
        "value_kind": "curve",
        "curve_x": [0.0, 1.0],
        "values": [0.0, 0.6],
        "length": 2,
    },
}


_P_NOM_OF_GAS = {
    "component_type": "Generator",
    "component_name": "gas",
    "attribute": "p_nom",
    "is_unmapped": False,
    "is_output": False,
    "added_in": 1,
}


async def _insert_value(engine: AsyncEngine, network_id: int, columns: dict[str, Any]) -> None:
    statement = insert(VALUE).values(network_id=network_id, **_P_NOM_OF_GAS, **columns)
    async with engine.begin() as connection:
        await connection.execute(statement)


async def _count_rows(engine: AsyncEngine, table: str) -> int:
    async with engine.connect() as connection:
        count = (await connection.execute(text(f"SELECT count(*) FROM {table}"))).scalar_one()
    return int(count)


@pytest.mark.parametrize("columns", _ACCEPTED_VALUES.values(), ids=list(_ACCEPTED_VALUES))
def test_a_value_row_fills_the_columns_of_its_kind(
    postgresql_url: str, columns: dict[str, Any]
) -> None:
    # Arrange
    migrate_to_head(postgresql_url, PostgresqlLimits())
    north = _run_on_the_database(postgresql_url, lambda engine: _add_network(engine, "north"))

    # Act
    _run_on_the_database(
        postgresql_url, lambda engine: _insert_value(engine, north.network_id, columns)
    )

    # Assert
    assert _run_on_the_database(postgresql_url, lambda engine: _count_rows(engine, "value")) == 1


@pytest.mark.parametrize("columns", _REFUSED_VALUES.values(), ids=list(_REFUSED_VALUES))
def test_a_value_row_fills_no_column_its_kind_leaves_empty(
    postgresql_url: str, columns: dict[str, Any]
) -> None:
    # Arrange
    migrate_to_head(postgresql_url, PostgresqlLimits())
    north = _run_on_the_database(postgresql_url, lambda engine: _add_network(engine, "north"))

    # Act / Assert
    with pytest.raises(IntegrityError, match="ck_value_value_kind"):
        _run_on_the_database(
            postgresql_url, lambda engine: _insert_value(engine, north.network_id, columns)
        )


@pytest.mark.parametrize("columns", _REFUSED_LENGTHS.values(), ids=list(_REFUSED_LENGTHS))
def test_a_value_row_holds_a_length_only_for_a_series_and_only_its_own(
    postgresql_url: str, columns: dict[str, Any]
) -> None:
    # Arrange
    migrate_to_head(postgresql_url, PostgresqlLimits())
    north = _run_on_the_database(postgresql_url, lambda engine: _add_network(engine, "north"))

    # Act / Assert
    with pytest.raises(IntegrityError, match="ck_value_length"):
        _run_on_the_database(
            postgresql_url, lambda engine: _insert_value(engine, north.network_id, columns)
        )


def _find_value_check(name: str) -> str:
    check = next(
        constraint
        for constraint in VALUE.constraints
        if isinstance(constraint, CheckConstraint) and constraint.name == f"ck_value_{name}"
    )
    return str(check.sqltext)


async def _read_value_check_definitions(engine: AsyncEngine, name: str) -> list[str]:
    async with engine.connect() as connection:
        await connection.execute(text("CREATE TEMPORARY TABLE probe (LIKE value)"))
        await connection.execute(
            text(f"ALTER TABLE probe ADD CONSTRAINT probe_check CHECK ({_find_value_check(name)})")
        )
        definitions = await connection.execute(
            text(
                "SELECT pg_get_constraintdef(oid) FROM pg_constraint"
                " WHERE conname IN (:created, 'probe_check')"
            ),
            {"created": f"ck_value_{name}"},
        )
        return [str(definition) for definition in definitions.scalars()]


@pytest.mark.parametrize("name", ["value_kind", "length"])
def test_the_migrations_create_each_value_check_of_the_schema(
    postgresql_url: str, name: str
) -> None:
    """Autogenerate does not compare a check constraint."""
    # Arrange
    migrate_to_head(postgresql_url, PostgresqlLimits())

    # Act
    created, declared = _run_on_the_database(
        postgresql_url, lambda engine: _read_value_check_definitions(engine, name)
    )

    # Assert
    assert created == declared


class _Lineage(NamedTuple):
    listed: str
    removal: str
    listing: str


_LINEAGES = [
    _Lineage("component", "component_removal", "keyframe_component"),
    _Lineage("value", "value_removal", "keyframe_value"),
]
_LISTED_ROWS: dict[str, dict[str, Any]] = {
    "component": {"component_type": "Generator", "name": "gas", "added_in": 1},
    "value": _P_NOM_OF_GAS | {"value_kind": "scalar", "number_value": 500.0},
}


async def _create_listed_row(engine: AsyncEngine, listed: str, network_id: int) -> int:
    table = METADATA.tables[listed]
    columns = _LISTED_ROWS[listed] | {"network_id": network_id}
    statement = insert(table).values(columns).returning(table.c.row_id)
    async with engine.begin() as connection:
        row_id = (await connection.execute(statement)).scalar_one()
    return int(row_id)


async def _insert_row(engine: AsyncEngine, table: str, columns: dict[str, Any]) -> None:
    async with engine.begin() as connection:
        await connection.execute(insert(METADATA.tables[table]).values(columns))


class _TwoNetworks(NamedTuple):
    north: _Keyframe
    south: _Keyframe
    south_row_id: int


def _add_two_networks(url: str, listed: str) -> _TwoNetworks:
    migrate_to_head(url, PostgresqlLimits())
    north = _run_on_the_database(url, lambda engine: _add_network(engine, "north"))
    south = _run_on_the_database(url, lambda engine: _add_network(engine, "south"))
    row_id = _run_on_the_database(
        url, lambda engine: _create_listed_row(engine, listed, south.network_id)
    )
    return _TwoNetworks(north, south, row_id)


@pytest.mark.parametrize("lineage", _LINEAGES, ids=[lineage.listed for lineage in _LINEAGES])
def test_a_removal_and_a_keyframe_row_may_name_a_row_of_their_own_network(
    postgresql_url: str, lineage: _Lineage
) -> None:
    # Arrange
    networks = _add_two_networks(postgresql_url, lineage.listed)
    south = networks.south
    row = {"row_id": networks.south_row_id, "network_id": south.network_id}

    # Act
    _run_on_the_database(
        postgresql_url,
        lambda engine: _insert_row(engine, lineage.removal, row | {"removed_in": 1}),
    )
    _run_on_the_database(
        postgresql_url,
        lambda engine: _insert_row(
            engine, lineage.listing, row | {"keyframe_id": south.keyframe_id}
        ),
    )

    # Assert
    removals = _run_on_the_database(
        postgresql_url, lambda engine: _count_rows(engine, lineage.removal)
    )
    listings = _run_on_the_database(
        postgresql_url, lambda engine: _count_rows(engine, lineage.listing)
    )
    assert (removals, listings) == (1, 1)


@pytest.mark.parametrize("lineage", _LINEAGES, ids=[lineage.listed for lineage in _LINEAGES])
def test_a_removal_may_not_name_a_row_of_another_network(
    postgresql_url: str, lineage: _Lineage
) -> None:
    # Arrange
    networks = _add_two_networks(postgresql_url, lineage.listed)
    removal = {
        "row_id": networks.south_row_id,
        "removed_in": 1,
        "network_id": networks.north.network_id,
    }

    # Act / Assert
    with pytest.raises(IntegrityError, match=f"fk_{lineage.removal}_row_id_network_id"):
        _run_on_the_database(
            postgresql_url, lambda engine: _insert_row(engine, lineage.removal, removal)
        )


@pytest.mark.parametrize("lineage", _LINEAGES, ids=[lineage.listed for lineage in _LINEAGES])
def test_a_keyframe_may_not_list_a_row_of_another_network(
    postgresql_url: str, lineage: _Lineage
) -> None:
    # Arrange
    networks = _add_two_networks(postgresql_url, lineage.listed)
    north = networks.north
    listing = {
        "keyframe_id": north.keyframe_id,
        "row_id": networks.south_row_id,
        "network_id": north.network_id,
    }

    # Act / Assert
    with pytest.raises(IntegrityError, match=f"fk_{lineage.listing}_row_id_network_id"):
        _run_on_the_database(
            postgresql_url, lambda engine: _insert_row(engine, lineage.listing, listing)
        )


@pytest.mark.parametrize("lineage", _LINEAGES, ids=[lineage.listed for lineage in _LINEAGES])
def test_a_keyframe_row_may_not_name_another_network_than_its_keyframe(
    postgresql_url: str, lineage: _Lineage
) -> None:
    # Arrange
    networks = _add_two_networks(postgresql_url, lineage.listed)
    listing = {
        "keyframe_id": networks.north.keyframe_id,
        "row_id": networks.south_row_id,
        "network_id": networks.south.network_id,
    }

    # Act / Assert
    with pytest.raises(IntegrityError, match=f"fk_{lineage.listing}_keyframe_id_network_id"):
        _run_on_the_database(
            postgresql_url, lambda engine: _insert_row(engine, lineage.listing, listing)
        )
