from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from pathlib import Path
from typing import NamedTuple

from alembic import command
from alembic.config import Config
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine
from sqlalchemy.pool import NullPool

from tz_ps_datawarehouse.adapters.outbound.event_loop_thread import EventLoopThread

logger = logging.getLogger(__name__)

_MIGRATIONS = "_migrations"

MIGRATION_LOCK_KEY = 7_302_918_464
"""An arbitrary advisory lock key, held for the whole of a migration so that processes
starting together on one database apply each revision once."""


class LoopBoundEngine(NamedTuple):
    """An engine whose every call runs on one event loop thread, which ``stop`` ends."""

    engine: AsyncEngine
    loop_thread: EventLoopThread
    stop: Callable[[], None]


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


def start_migrated_engine(url: str) -> LoopBoundEngine:
    migrate_to_head(url)
    engine = build_engine(url)
    running = ExitStack()
    loop_thread = running.enter_context(EventLoopThread(call_seconds=CALL_TIMEOUT_SECONDS))
    running.callback(_dispose_on_the_loop_thread, engine, loop_thread)
    return LoopBoundEngine(engine, loop_thread, running.close)


async def stop_engine(engine: AsyncEngine) -> None:
    try:
        await engine.dispose()
    except Exception:
        logger.exception("a PostgreSQL engine did not close its connections")


def migrate_to_head(url: str) -> None:
    """A worker thread runs it on a loop of its own, so a caller on a running loop can call it."""
    with ThreadPoolExecutor(max_workers=1) as worker:
        worker.submit(lambda: asyncio.run(_migrate(url))).result()


def build_migration_config() -> Config:
    configuration = Config()
    configuration.set_main_option("script_location", str(Path(__file__).parent / _MIGRATIONS))
    return configuration


def _dispose_on_the_loop_thread(engine: AsyncEngine, loop_thread: EventLoopThread) -> None:
    try:
        loop_thread.run_until_complete(stop_engine(engine), timeout=loop_thread.stop_seconds)
    except TimeoutError:
        logger.warning("the event loop is busy, so the engine's connections end with the process")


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


def _upgrade_to_head(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.upgrade(configuration, "head")
