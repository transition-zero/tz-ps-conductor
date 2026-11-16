"""Revision 0025 names the workflow run of a solve, as SQLite revision 0030 does.

The two must link the same keys: a key that one fills in and the other leaves empty would
make a sweep delete a run's solves on one database and leave them on the other.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Iterator

import pytest
from alembic import command
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import build_migration_config

_REVISION_BEFORE_THE_LINK = "0024"

_INSERT_SOLVE = (
    "INSERT INTO runs (run_id, input_kind, input_framework, input_topology_key, "
    "input_series_key, target_kind, target_topology_key, target_series_key, "
    "idempotency_key, solve_params_json, method, created_at) "
    "VALUES (:run_id, 'handover', 'pypsa', 'in/topology.json', 'in/series.parquet', "
    "'handover', 'out/topology.json', 'out/series.parquet', :key, '{}', 'optimize', now())"
)

# Each key and the workflow run the two revisions must agree on, or None for no link.
_KEYS = {
    "a key naming a run and a step": ("workflow:wf-1:solve", "wf-1"),
    "a step key that holds a colon": ("workflow:wf-1:loop/1:solve", "wf-1"),
    "a key naming a run and no step": ("workflow:wf-1", None),
    "a key naming no run": ("workflow::solve", None),
    "a key of another shape": ("my-own-key", None),
}


def _run_on_a_connection(url: str, work: Callable[[AsyncConnection], object]) -> None:
    async def run() -> None:
        engine = create_async_engine(url, poolclass=NullPool)
        try:
            async with engine.begin() as connection:
                await work(connection)  # type: ignore[misc]
        finally:
            await engine.dispose()

    asyncio.run(run())


def _upgrade_to_the_revision_before_the_link(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.upgrade(configuration, _REVISION_BEFORE_THE_LINK)


@pytest.fixture()
def linked_runs(postgresql_url: str) -> Iterator[dict[str, str | None]]:
    read: dict[str, str | None] = {}

    async def insert(connection: AsyncConnection) -> None:
        await connection.run_sync(_upgrade_to_the_revision_before_the_link)
        for label, (key, _) in _KEYS.items():
            await connection.execute(text(_INSERT_SOLVE), {"run_id": label, "key": key})

    _run_on_a_connection(postgresql_url, insert)

    async def upgrade_and_read(connection: AsyncConnection) -> None:
        await connection.run_sync(_migrate_to_head)
        rows = await connection.execute(text("SELECT run_id, workflow_run_id FROM runs"))
        read.update(dict(rows.all()))

    _run_on_a_connection(postgresql_url, upgrade_and_read)
    yield read


def _migrate_to_head(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.upgrade(configuration, "head")


_LINKS = [(label, expected) for label, (_, expected) in _KEYS.items()]


@pytest.mark.parametrize(("label", "expected"), _LINKS)
def test_0015_links_the_keys_that_sqlite_links(
    linked_runs: dict[str, str | None], label: str, expected: str | None
) -> None:
    assert linked_runs[label] == expected
