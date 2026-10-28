from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine
from sqlalchemy.pool import NullPool

from tz_ps_datawarehouse.postgresql_limits import PostgresqlLimits

_MIGRATIONS = "_migrations"

MIGRATION_LOCK_KEY = 7_302_918_464
"""An arbitrary advisory lock key, held for the whole of a migration so that processes
starting together on one database apply each revision once."""


def build_engine(url: str, limits: PostgresqlLimits) -> AsyncEngine:
    return create_async_engine(
        url,
        pool_pre_ping=True,
        pool_size=limits.pool_size,
        max_overflow=limits.max_overflow,
        connect_args=_build_connect_arguments(limits),
    )


def build_unpooled_engine(url: str, limits: PostgresqlLimits) -> AsyncEngine:
    return create_async_engine(
        url, poolclass=NullPool, connect_args=_build_connect_arguments(limits)
    )


def _build_connect_arguments(limits: PostgresqlLimits) -> dict[str, float]:
    return {
        "timeout": limits.connect_timeout_seconds,
        "command_timeout": limits.command_timeout_seconds,
    }


def migrate_to_head(url: str, limits: PostgresqlLimits) -> None:
    """A worker thread runs it on a loop of its own, so a caller on a running loop can call it.

    Only the connect is limited: a migration waits on the advisory lock while another
    process migrates."""
    with ThreadPoolExecutor(max_workers=1) as worker:
        worker.submit(lambda: asyncio.run(_migrate(url, limits))).result()


async def _migrate(url: str, limits: PostgresqlLimits) -> None:
    engine = create_async_engine(
        url, poolclass=NullPool, connect_args={"timeout": limits.connect_timeout_seconds}
    )
    try:
        async with engine.begin() as connection:
            await connection.execute(
                text("SELECT pg_advisory_xact_lock(:key)"), {"key": MIGRATION_LOCK_KEY}
            )
            await connection.run_sync(_upgrade_to_head)
    finally:
        await engine.dispose()


def build_migration_config() -> Config:
    configuration = Config()
    configuration.set_main_option("script_location", str(Path(__file__).parent / _MIGRATIONS))
    return configuration


def _upgrade_to_head(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.upgrade(configuration, "head")
