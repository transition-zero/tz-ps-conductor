from __future__ import annotations

import asyncio
import importlib.util
import logging
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from pathlib import Path
from typing import Any, NamedTuple

from alembic import command
from alembic.config import Config
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine
from sqlalchemy.pool import NullPool

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound.event_loop_thread import EventLoopThread
from tz_ps_datawarehouse.errors import PostgresqlDriverNotInstalledError
from tz_ps_datawarehouse.postgresql_limits import PostgresqlLimits

logger = logging.getLogger(__name__)

_MIGRATIONS = "_migrations"
_DRIVER = "asyncpg"

MIGRATION_LOCK_KEY = 7_302_918_464
"""An arbitrary advisory lock key, held for the whole of a migration so that processes
starting together on one database apply each revision once."""


class LoopBoundEngine(NamedTuple):
    """An engine whose every call runs on one event loop thread, which ``stop`` ends."""

    engine: AsyncEngine
    loop_thread: EventLoopThread
    stop: Callable[[], None]
    unpooled_engine: AsyncEngine


def build_engine(url: str, limits: PostgresqlLimits) -> AsyncEngine:
    return _create_engine(
        url,
        pool_pre_ping=True,
        pool_size=limits.pool_size,
        max_overflow=limits.max_overflow,
        connect_args=_build_connect_arguments(limits),
    )


def _create_engine(url: str, **options: Any) -> AsyncEngine:
    _validate_driver_installed()
    return create_async_engine(url, **options)


def _validate_driver_installed() -> None:
    if importlib.util.find_spec(_DRIVER) is None:
        raise_logged(logger, PostgresqlDriverNotInstalledError())


def start_migrated_engine(url: str, limits: PostgresqlLimits) -> LoopBoundEngine:
    migrate_to_head(url, limits)
    engine = build_engine(url, limits)
    unpooled_engine = build_unpooled_engine(url, limits)
    running = ExitStack()
    loop_thread = running.enter_context(EventLoopThread(call_seconds=limits.call_timeout_seconds))
    running.callback(_dispose_on_the_loop_thread, engine, loop_thread)
    running.callback(_dispose_on_the_loop_thread, unpooled_engine, loop_thread)
    return LoopBoundEngine(engine, loop_thread, running.close, unpooled_engine)


async def stop_engine(engine: AsyncEngine) -> None:
    try:
        await engine.dispose()
    except Exception:
        logger.exception("a PostgreSQL engine did not close its connections")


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


def build_migration_config() -> Config:
    configuration = Config()
    configuration.set_main_option("script_location", str(Path(__file__).parent / _MIGRATIONS))
    return configuration


def _dispose_on_the_loop_thread(engine: AsyncEngine, loop_thread: EventLoopThread) -> None:
    try:
        loop_thread.run_until_complete(stop_engine(engine), timeout=loop_thread.stop_seconds)
    except TimeoutError:
        logger.warning("the event loop is busy, so the engine's connections end with the process")


async def _migrate(url: str, limits: PostgresqlLimits) -> None:
    engine = _create_engine(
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


def _upgrade_to_head(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.upgrade(configuration, "head")
