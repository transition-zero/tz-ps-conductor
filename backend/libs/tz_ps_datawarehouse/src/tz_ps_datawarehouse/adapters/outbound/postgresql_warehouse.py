"""Both forms of the PostgreSQL warehouse, each over a database migrated to head."""

from __future__ import annotations

import logging
from functools import partial

from sqlalchemy.ext.asyncio import AsyncEngine

from tz_ps_datawarehouse.adapters.outbound._postgresql_engine import build_engine, migrate
from tz_ps_datawarehouse.adapters.outbound._postgresql_settings import PostgresqlSettings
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
from tz_ps_datawarehouse.adapters.outbound.postgresql_series_archive import (
    PostgresqlSeriesArchive,
)
from tz_ps_datawarehouse.adapters.outbound.sync_wrappers import (
    SyncNetworkSearch,
    SyncNetworkWarehouse,
    SyncProjectWarehouse,
    SyncSeriesArchive,
)
from tz_ps_datawarehouse.warehouse import AsyncWarehouse, Warehouse

logger = logging.getLogger(__name__)


def build_postgresql_warehouse(settings: PostgresqlSettings) -> Warehouse:
    """Every call runs on one event loop thread of its own, which ``stop`` ends."""
    loop_thread = EventLoopThread()
    loop_thread.start()
    engine = build_engine(settings.url)
    stop = partial(_stop_on_the_loop_thread, engine, loop_thread)
    try:
        loop_thread.run_until_complete(migrate(engine))
    except BaseException:
        stop()
        raise
    return Warehouse(
        networks=SyncNetworkWarehouse(PostgresqlNetworkWarehouse(engine, settings), loop_thread),
        projects=SyncProjectWarehouse(PostgresqlProjectWarehouse(engine), loop_thread),
        stop=stop,
        search=SyncNetworkSearch(PostgresqlNetworkSearch(engine), loop_thread),
        archive=SyncSeriesArchive(PostgresqlSeriesArchive(engine, settings), loop_thread),
    )


def build_async_postgresql_warehouse(settings: PostgresqlSettings) -> AsyncWarehouse:
    """The connections open on the caller's event loop at the first call, so the
    migration runs on a loop of its own first."""
    build_postgresql_warehouse(settings).stop()
    engine = build_engine(settings.url)
    return AsyncWarehouse(
        networks=PostgresqlNetworkWarehouse(engine, settings),
        projects=PostgresqlProjectWarehouse(engine),
        stop=partial(_stop_engine, engine),
        search=PostgresqlNetworkSearch(engine),
        archive=PostgresqlSeriesArchive(engine, settings),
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
