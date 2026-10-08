"""Both forms of the PostgreSQL warehouse, each over a database migrated to head."""

from __future__ import annotations

from functools import partial

from tz_ps_datawarehouse.adapters.outbound._postgresql_engine import (
    build_engine,
    start_migrated_engine,
    stop_engine,
)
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


def build_postgresql_warehouse(url: str, limits: DuckdbLimits, keyframe_interval: int) -> Warehouse:
    """Every call runs on one event loop thread of its own, which ``stop`` ends."""
    started = start_migrated_engine(url)
    engine, loop_thread = started
    return Warehouse(
        networks=SyncNetworkWarehouse(
            PostgresqlNetworkWarehouse(engine, limits, keyframe_interval), loop_thread
        ),
        projects=SyncProjectWarehouse(PostgresqlProjectWarehouse(engine), loop_thread),
        stop=started.stop,
        search=SyncNetworkSearch(PostgresqlNetworkSearch(engine), loop_thread),
    )


def build_async_postgresql_warehouse(
    url: str, limits: DuckdbLimits, keyframe_interval: int
) -> AsyncWarehouse:
    """The connections open on the caller's event loop at the first call, so the
    migration runs on a loop of its own first."""
    start_migrated_engine(url).stop()
    engine = build_engine(url)
    return AsyncWarehouse(
        networks=PostgresqlNetworkWarehouse(engine, limits, keyframe_interval),
        projects=PostgresqlProjectWarehouse(engine),
        stop=partial(stop_engine, engine),
        search=PostgresqlNetworkSearch(engine),
    )
