"""Both forms of the PostgreSQL warehouse, each over a database migrated to head."""

from __future__ import annotations

import logging
from functools import partial

from sqlalchemy.ext.asyncio import AsyncEngine

from tz_ps_datawarehouse.adapters.outbound._postgresql_engine import build_engine, migrate
from tz_ps_datawarehouse.adapters.outbound.event_loop_thread import STOP_SECONDS, EventLoopThread
from tz_ps_datawarehouse.adapters.outbound.postgresql_network_search import (
    PostgresqlNetworkSearch,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql_network_warehouse import (
    PostgresqlNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql_project_warehouse import (
    PostgresqlProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.sync_wrappers import (
    SyncNetworkSearch,
    SyncNetworkWarehouse,
    SyncProjectWarehouse,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.warehouse import AsyncWarehouse, Warehouse

logger = logging.getLogger(__name__)


def build_postgresql_warehouse(url: str, limits: DuckdbLimits, keyframe_interval: int) -> Warehouse:
    """Every call runs on one event loop thread of its own, which ``stop`` ends."""
    loop_thread = EventLoopThread()
    loop_thread.start()
    engine = build_engine(url)
    stop = partial(_stop_on_the_loop_thread, engine, loop_thread)
    try:
        loop_thread.run_until_complete(migrate(engine))
    except BaseException:
        stop()
        raise
    return Warehouse(
        networks=SyncNetworkWarehouse(
            PostgresqlNetworkWarehouse(engine, limits, keyframe_interval), loop_thread
        ),
        projects=SyncProjectWarehouse(PostgresqlProjectWarehouse(engine), loop_thread),
        stop=stop,
        search=SyncNetworkSearch(PostgresqlNetworkSearch(engine), loop_thread),
    )


def build_async_postgresql_warehouse(
    url: str, limits: DuckdbLimits, keyframe_interval: int
) -> AsyncWarehouse:
    """The connections open on the caller's event loop at the first call, so the
    migration runs on a loop of its own first."""
    build_postgresql_warehouse(url, limits, keyframe_interval).stop()
    engine = build_engine(url)
    return AsyncWarehouse(
        networks=PostgresqlNetworkWarehouse(engine, limits, keyframe_interval),
        projects=PostgresqlProjectWarehouse(engine),
        stop=partial(_stop_engine, engine),
        search=PostgresqlNetworkSearch(engine),
    )


def _stop_on_the_loop_thread(engine: AsyncEngine, loop_thread: EventLoopThread) -> None:
    try:
        loop_thread.run_until_complete(_stop_engine(engine), timeout=STOP_SECONDS)
    except TimeoutError:
        logger.warning("the warehouse event loop is busy, so its connections end with the process")
    finally:
        loop_thread.stop()


async def _stop_engine(engine: AsyncEngine) -> None:
    try:
        await engine.dispose()
    except Exception:
        logger.exception("the PostgreSQL warehouse did not close its connections")
