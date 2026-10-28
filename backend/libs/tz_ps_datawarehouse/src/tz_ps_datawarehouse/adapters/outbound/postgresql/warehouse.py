"""Both forms of the PostgreSQL warehouse, each over a database migrated to head."""

from __future__ import annotations

import logging
from contextlib import ExitStack
from functools import partial

from sqlalchemy.ext.asyncio import AsyncEngine

from tz_ps_datawarehouse.adapters.outbound.event_loop_thread import EventLoopThread
from tz_ps_datawarehouse.adapters.outbound.postgresql._attempt_locks import AttemptLocks
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import (
    build_engine,
    build_unpooled_engine,
    migrate_to_head,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.network_search import (
    PostgresqlNetworkSearch,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.network_warehouse import (
    PostgresqlNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.project_warehouse import (
    PostgresqlProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.sync_wrappers import (
    SyncNetworkSearch,
    SyncNetworkWarehouse,
    SyncProjectWarehouse,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.postgresql_limits import PostgresqlLimits
from tz_ps_datawarehouse.warehouse import AsyncWarehouse, Warehouse

logger = logging.getLogger(__name__)


def build_postgresql_warehouse(
    url: str, limits: DuckdbLimits, keyframe_interval: int, postgresql_limits: PostgresqlLimits
) -> Warehouse:
    """Every call runs on one event loop thread of its own, which ``stop`` ends."""
    migrate_to_head(url, postgresql_limits)
    engine = build_engine(url, postgresql_limits)
    lock_engine = build_unpooled_engine(url, postgresql_limits)
    running = ExitStack()
    loop_thread = running.enter_context(
        EventLoopThread(call_seconds=postgresql_limits.call_timeout_seconds)
    )
    running.callback(_dispose_on_the_loop_thread, engine, loop_thread)
    running.callback(_dispose_on_the_loop_thread, lock_engine, loop_thread)
    networks = PostgresqlNetworkWarehouse(
        engine, AttemptLocks(lock_engine), limits, keyframe_interval
    )
    return Warehouse(
        networks=SyncNetworkWarehouse(networks, loop_thread),
        projects=SyncProjectWarehouse(PostgresqlProjectWarehouse(engine), loop_thread),
        stop=running.close,
        search=SyncNetworkSearch(PostgresqlNetworkSearch(engine), loop_thread),
    )


def build_async_postgresql_warehouse(
    url: str, limits: DuckdbLimits, keyframe_interval: int, postgresql_limits: PostgresqlLimits
) -> AsyncWarehouse:
    migrate_to_head(url, postgresql_limits)
    engine = build_engine(url, postgresql_limits)
    lock_engine = build_unpooled_engine(url, postgresql_limits)
    return AsyncWarehouse(
        networks=PostgresqlNetworkWarehouse(
            engine, AttemptLocks(lock_engine), limits, keyframe_interval
        ),
        projects=PostgresqlProjectWarehouse(engine),
        stop=partial(_stop_engines, engine, lock_engine),
        search=PostgresqlNetworkSearch(engine),
    )


def _dispose_on_the_loop_thread(engine: AsyncEngine, loop_thread: EventLoopThread) -> None:
    try:
        loop_thread.run_until_complete(_stop_engines(engine), timeout=loop_thread.stop_seconds)
    except TimeoutError:
        logger.warning("the warehouse event loop is busy, so its connections end with the process")


async def _stop_engines(*engines: AsyncEngine) -> None:
    for engine in engines:
        try:
            await engine.dispose()
        except Exception:
            logger.exception("the PostgreSQL warehouse did not close its connections")
