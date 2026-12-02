"""Both forms of the PostgreSQL warehouse, each over a database migrated to head."""

from __future__ import annotations

from functools import partial

from sqlalchemy.ext.asyncio import AsyncEngine
from tz_ps_ports import ObjectStore

from tz_ps_datawarehouse.adapters.outbound._unassigned_project import (
    discard_an_empty_unassigned_project,
)
from tz_ps_datawarehouse.adapters.outbound.event_loop_thread import EventLoopThread
from tz_ps_datawarehouse.adapters.outbound.postgresql._attempt_locks import AttemptLocks
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import (
    LoopBoundEngine,
    build_engine,
    build_unpooled_engine,
    migrate_to_head,
    stop_engine,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.dashboard_warehouse import (
    PostgresqlDashboardWarehouse,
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
    SyncDashboardWarehouse,
    SyncNetworkWarehouse,
    SyncProjectWarehouse,
    SyncWorkflowWarehouse,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.postgresql_limits import PostgresqlLimits
from tz_ps_datawarehouse.warehouse import AsyncWarehouse, Warehouse


def build_postgresql_warehouse(
    started: LoopBoundEngine,
    limits: DuckdbLimits,
    keyframe_interval: int,
    *,
    object_store: ObjectStore,
) -> Warehouse:
    """Every call runs on the engine's loop thread; whoever started the engine stops it."""
    engine, loop_thread = started.engine, started.loop_thread
    networks = PostgresqlNetworkWarehouse(
        engine, AttemptLocks(started.unpooled_engine), limits, keyframe_interval
    )
    projects = SyncProjectWarehouse(PostgresqlProjectWarehouse(engine), loop_thread)
    discard_an_empty_unassigned_project(projects)
    return Warehouse(
        networks=SyncNetworkWarehouse(networks, loop_thread),
        projects=projects,
        workflows=SyncWorkflowWarehouse(
            PostgresqlWorkflowWarehouse(engine, object_store), loop_thread
        ),
        dashboards=SyncDashboardWarehouse(PostgresqlDashboardWarehouse(engine), loop_thread),
    )


def build_async_postgresql_warehouse(
    url: str,
    limits: DuckdbLimits,
    keyframe_interval: int,
    postgresql_limits: PostgresqlLimits,
    *,
    object_store: ObjectStore,
) -> AsyncWarehouse:
    migrate_to_head(url, postgresql_limits)
    _discard_an_empty_unassigned_project(url, postgresql_limits)
    engine = build_engine(url, postgresql_limits)
    lock_engine = build_unpooled_engine(url, postgresql_limits)
    return AsyncWarehouse(
        networks=PostgresqlNetworkWarehouse(
            engine, AttemptLocks(lock_engine), limits, keyframe_interval
        ),
        projects=PostgresqlProjectWarehouse(engine),
        workflows=PostgresqlWorkflowWarehouse(engine, object_store),
        dashboards=PostgresqlDashboardWarehouse(engine),
        stop=partial(_stop_engines, engine, lock_engine),
    )


def _discard_an_empty_unassigned_project(url: str, limits: PostgresqlLimits) -> None:
    """On a loop of its own, so a caller on a running loop can call it, and on an engine of
    its own, since a pool binds to the loop that opened it."""
    engine = build_unpooled_engine(url, limits)
    with EventLoopThread(call_seconds=limits.call_timeout_seconds) as loop_thread:
        try:
            projects = SyncProjectWarehouse(PostgresqlProjectWarehouse(engine), loop_thread)
            discard_an_empty_unassigned_project(projects)
        finally:
            loop_thread.run_until_complete(stop_engine(engine))


async def _stop_engines(*engines: AsyncEngine) -> None:
    for engine in engines:
        await stop_engine(engine)
