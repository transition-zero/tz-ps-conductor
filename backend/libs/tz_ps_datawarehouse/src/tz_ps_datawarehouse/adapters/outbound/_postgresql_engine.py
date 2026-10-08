from __future__ import annotations

import logging
from pathlib import Path
from typing import NamedTuple

from alembic import command
from alembic.config import Config
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from tz_ps_datawarehouse.adapters.outbound.event_loop_thread import STOP_SECONDS, EventLoopThread

logger = logging.getLogger(__name__)

_MIGRATIONS = "_postgresql_migrations"

MIGRATION_LOCK_KEY = 7_302_918_464
"""An arbitrary advisory lock key, held for the whole of a migration so that processes
starting together on one database apply each revision once."""


class LoopBoundEngine(NamedTuple):
    """An engine whose every call runs on one event loop thread, which ``stop`` ends."""

    engine: AsyncEngine
    loop_thread: EventLoopThread

    def stop(self) -> None:
        try:
            self.loop_thread.run_until_complete(stop_engine(self.engine), timeout=STOP_SECONDS)
        except TimeoutError:
            logger.warning(
                "the event loop is busy, so the engine's connections end with the process"
            )
        finally:
            self.loop_thread.stop()


def build_engine(url: str) -> AsyncEngine:
    return create_async_engine(url)


def start_migrated_engine(url: str) -> LoopBoundEngine:
    loop_thread = EventLoopThread()
    loop_thread.start()
    started = LoopBoundEngine(build_engine(url), loop_thread)
    try:
        loop_thread.run_until_complete(migrate(started.engine))
    except BaseException:
        started.stop()
        raise
    return started


async def stop_engine(engine: AsyncEngine) -> None:
    try:
        await engine.dispose()
    except Exception:
        logger.exception("a PostgreSQL engine did not close its connections")


async def migrate(engine: AsyncEngine) -> None:
    async with engine.begin() as connection:
        await connection.execute(
            text("SELECT pg_advisory_xact_lock(:key)"), {"key": MIGRATION_LOCK_KEY}
        )
        await connection.run_sync(_upgrade_to_head)


def build_migration_config() -> Config:
    configuration = Config()
    configuration.set_main_option("script_location", str(Path(__file__).parent / _MIGRATIONS))
    return configuration


def _upgrade_to_head(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.upgrade(configuration, "head")
