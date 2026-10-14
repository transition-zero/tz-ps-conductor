from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine
from sqlalchemy.pool import NullPool

_MIGRATIONS = "_postgresql_migrations"

MIGRATION_LOCK_KEY = 7_302_918_464
"""An arbitrary advisory lock key, held for the whole of a migration so that processes
starting together on one database apply each revision once."""


POOL_SIZE = 10
"""The connections kept open while idle, few enough that several processes fit under
PostgreSQL's default ``max_connections`` of 100."""

MAX_OVERFLOW = 40
"""The pool then holds 50 in a burst: one for each of AnyIO's 40 worker threads, and 10 for
the runner's workers."""

CONNECT_TIMEOUT_SECONDS = 10.0
"""asyncpg's own default is 60 seconds."""

COMMAND_TIMEOUT_SECONDS = 60.0
"""Longer than any one statement a warehouse call sends, so it ends only a statement that
waits on a lock or on a lost server; the test of a pooled connection before use obeys it too."""

CALL_TIMEOUT_SECONDS = 300.0
"""The limit of one call of the sync form, which ends a call that waits on something the
driver's own limits do not cover."""


def build_engine(url: str, command_seconds: float = COMMAND_TIMEOUT_SECONDS) -> AsyncEngine:
    return create_async_engine(
        url,
        pool_pre_ping=True,
        pool_size=POOL_SIZE,
        max_overflow=MAX_OVERFLOW,
        connect_args={"timeout": CONNECT_TIMEOUT_SECONDS, "command_timeout": command_seconds},
    )


def migrate_to_head(url: str) -> None:
    """A worker thread runs it on a loop of its own, so a caller on a running loop can call it."""
    with ThreadPoolExecutor(max_workers=1) as worker:
        worker.submit(lambda: asyncio.run(_migrate(url))).result()


async def _migrate(url: str) -> None:
    engine = create_async_engine(url, poolclass=NullPool)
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
