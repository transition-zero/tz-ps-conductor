from __future__ import annotations

from sqlalchemy import delete, select
from sqlalchemy.dialects.sqlite import insert as build_sqlite_insert
from tz_ps_models import validate_storable_text

from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_engine, migrate
from tz_ps_datawarehouse.adapters.outbound.sqlite._schema import EXECUTOR_HEARTBEATS
from tz_ps_datawarehouse.heartbeat_store import ExecutorHeartbeatStore


class SqliteExecutorHeartbeatStore(ExecutorHeartbeatStore):
    def __init__(self, url: str) -> None:
        self._engine = build_engine(url)
        migrate(self._engine)

    def record_beat(self, executor_id: str, beat_at: float) -> None:
        validate_storable_text(executor_id)
        statement = build_sqlite_insert(EXECUTOR_HEARTBEATS).values(
            executor_id=executor_id, beat_at=beat_at
        )
        upsert = statement.on_conflict_do_update(
            index_elements=[EXECUTOR_HEARTBEATS.c.executor_id],
            set_={"beat_at": statement.excluded.beat_at},
        )
        with self._engine.begin() as connection:
            connection.execute(upsert)

    def list_live_executor_ids(self, since: float) -> list[str]:
        query = (
            select(EXECUTOR_HEARTBEATS.c.executor_id)
            .where(EXECUTOR_HEARTBEATS.c.beat_at >= since)
            .order_by(EXECUTOR_HEARTBEATS.c.executor_id)
        )
        with self._engine.connect() as connection:
            return list(connection.execute(query).scalars())

    def discard_beats_before(self, before: float) -> None:
        with self._engine.begin() as connection:
            connection.execute(
                delete(EXECUTOR_HEARTBEATS).where(EXECUTOR_HEARTBEATS.c.beat_at < before)
            )
