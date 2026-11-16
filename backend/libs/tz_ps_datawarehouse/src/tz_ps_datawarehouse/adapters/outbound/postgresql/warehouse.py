"""Both forms of the PostgreSQL warehouse, each over a database migrated to head."""

from __future__ import annotations

from functools import partial

from sqlalchemy.ext.asyncio import AsyncEngine

from tz_ps_datawarehouse.adapters.outbound.postgresql._attempt_locks import AttemptLocks
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import (
    LoopBoundEngine,
    build_engine,
    build_unpooled_engine,
    migrate_to_head,
    stop_engine,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.network_warehouse import (
    PostgresqlNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.project_warehouse import (
    PostgresqlProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.workflow_warehouse import (
    PostgresqlWorkflowWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.sync_wrappers import (
    SyncNetworkWarehouse,
    SyncProjectWarehouse,
    SyncWorkflowWarehouse,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.postgresql_limits import PostgresqlLimits
from tz_ps_datawarehouse.warehouse import AsyncWarehouse, Warehouse


def build_postgresql_warehouse(
    started: LoopBoundEngine, limits: DuckdbLimits, keyframe_interval: int
) -> Warehouse:
    """Every call runs on the engine's loop thread; whoever started the engine stops it."""
    engine, loop_thread = started.engine, started.loop_thread
    networks = PostgresqlNetworkWarehouse(
        engine, AttemptLocks(started.unpooled_engine), limits, keyframe_interval
    )
    return Warehouse(
        networks=SyncNetworkWarehouse(networks, loop_thread),
        projects=SyncProjectWarehouse(PostgresqlProjectWarehouse(engine), loop_thread),
        workflows=SyncWorkflowWarehouse(PostgresqlWorkflowWarehouse(engine), loop_thread),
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
        workflows=PostgresqlWorkflowWarehouse(engine),
        stop=partial(_stop_engines, engine, lock_engine),
    )


async def _stop_engines(*engines: AsyncEngine) -> None:
    for engine in engines:
        await stop_engine(engine)
