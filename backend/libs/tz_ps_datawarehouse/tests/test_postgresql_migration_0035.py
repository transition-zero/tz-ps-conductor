"""Revision 0035 gives a version its dimensions on PostgreSQL."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any

from alembic import command
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import build_migration_config

_REVISION_BEFORE_THE_DIMENSIONS = "0034"

_SELECT_THE_COLUMN = (
    "SELECT is_nullable FROM information_schema.columns "
    "WHERE table_name = 'version' AND column_name = 'dimensions'"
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
    _migrate(postgresql_url, command.upgrade, _REVISION_BEFORE_THE_DIMENSIONS)
    assert _read_the_column(postgresql_url) == []

    # Act
    _migrate(postgresql_url, command.upgrade, "0035")

    # Assert
    assert _read_the_column(postgresql_url) == ["YES"]


def test_the_downgrade_removes_the_column(postgresql_url: str) -> None:
    # Arrange
    _migrate(postgresql_url, command.upgrade, "0035")

    # Act
    _migrate(postgresql_url, command.downgrade, _REVISION_BEFORE_THE_DIMENSIONS)

    # Assert
    assert _read_the_column(postgresql_url) == []
