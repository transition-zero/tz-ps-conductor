"""Both forms of the PostgreSQL warehouse, each over a database migrated to head."""

from __future__ import annotations

from functools import partial

from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import (
    LoopBoundEngine,
    build_engine,
    migrate_to_head,
    stop_engine,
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


def build_postgresql_warehouse(
    started: LoopBoundEngine, limits: DuckdbLimits, keyframe_interval: int
) -> Warehouse:
    """Every call runs on the engine's loop thread; whoever started the engine stops it."""
    engine, loop_thread, _ = started
    return Warehouse(
        networks=SyncNetworkWarehouse(
            PostgresqlNetworkWarehouse(engine, limits, keyframe_interval), loop_thread
        ),
        projects=SyncProjectWarehouse(PostgresqlProjectWarehouse(engine), loop_thread),
        search=SyncNetworkSearch(PostgresqlNetworkSearch(engine), loop_thread),
    )


def build_async_postgresql_warehouse(
    url: str, limits: DuckdbLimits, keyframe_interval: int, postgresql_limits: PostgresqlLimits
) -> AsyncWarehouse:
    migrate_to_head(url, postgresql_limits)
    engine = build_engine(url, postgresql_limits)
    return AsyncWarehouse(
        networks=PostgresqlNetworkWarehouse(engine, limits, keyframe_interval),
        projects=PostgresqlProjectWarehouse(engine),
        stop=partial(stop_engine, engine),
        search=PostgresqlNetworkSearch(engine),
    )
