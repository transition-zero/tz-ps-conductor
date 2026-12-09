from __future__ import annotations

from tz_ps_models import validate_storable_text

from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_engine, migrate
from tz_ps_datawarehouse.adapters.outbound.sqlite.workflow_run_store import STATEMENTS
from tz_ps_datawarehouse.heartbeat_store import ExecutorHeartbeatStore


class SqliteExecutorHeartbeatStore(ExecutorHeartbeatStore):
    def __init__(self, url: str) -> None:
        self._engine = build_engine(url)
        migrate(self._engine)

    def record_beat(self, executor_id: str, beat_at: float) -> None:
        validate_storable_text(executor_id)
        with self._engine.begin() as connection:
            connection.execute(STATEMENTS.build_beat_upsert(executor_id, beat_at))

    def list_live_executor_ids(self, since: float) -> list[str]:
        with self._engine.connect() as connection:
            return list(connection.execute(STATEMENTS.build_live_executors_query(since)).scalars())

    def discard_beat(self, executor_id: str) -> None:
        with self._engine.begin() as connection:
            connection.execute(STATEMENTS.build_beat_delete(executor_id))

    def discard_beats_before(self, before: float) -> None:
        with self._engine.begin() as connection:
            connection.execute(STATEMENTS.build_beats_delete(before))
