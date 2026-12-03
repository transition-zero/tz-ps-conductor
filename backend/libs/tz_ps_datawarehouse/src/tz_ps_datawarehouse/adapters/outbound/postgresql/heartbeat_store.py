"""Executor heartbeats in the warehouse's PostgreSQL database, migrated by the same
revisions."""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncEngine
from tz_ps_models import validate_storable_text

from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import LoopBoundEngine
from tz_ps_datawarehouse.adapters.outbound.postgresql.workflow_run_store import STATEMENTS
from tz_ps_datawarehouse.adapters.outbound.sync_wrappers import SyncExecutorHeartbeatStore
from tz_ps_datawarehouse.heartbeat_store import (
    AsyncExecutorHeartbeatStore,
    ExecutorHeartbeatStore,
)


def build_postgresql_heartbeat_store(started: LoopBoundEngine) -> ExecutorHeartbeatStore:
    """Every call runs on the engine's loop thread; whoever started the engine stops it."""
    return SyncExecutorHeartbeatStore(
        PostgresqlExecutorHeartbeatStore(started.engine), started.loop_thread
    )


class PostgresqlExecutorHeartbeatStore(AsyncExecutorHeartbeatStore):
    def __init__(self, engine: AsyncEngine) -> None:
        self._engine = engine

    async def record_beat(self, executor_id: str, beat_at: float) -> None:
        validate_storable_text(executor_id)
        async with self._engine.begin() as connection:
            await connection.execute(STATEMENTS.build_beat_upsert(executor_id, beat_at))

    async def list_live_executor_ids(self, since: float) -> list[str]:
        async with self._engine.connect() as connection:
            rows = await connection.execute(STATEMENTS.build_live_executors_query(since))
            return list(rows.scalars())

    async def discard_beat(self, executor_id: str) -> None:
        async with self._engine.begin() as connection:
            await connection.execute(STATEMENTS.build_beat_delete(executor_id))

    async def discard_beats_before(self, before: float) -> None:
        async with self._engine.begin() as connection:
            await connection.execute(STATEMENTS.build_beats_delete(before))
