"""The statements an import store and an export store share, over a table of jobs that each
end in one outcome."""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any, ClassVar

from sqlalchemy import Column, Select, Table, Update, func, select
from tz_ps_models import validate_storable_text


class JobStatements:
    """``serialize_time`` answers a time in the form the database's time columns take. A
    subclass names the status values of a job that has no outcome yet."""

    live_statuses: ClassVar[tuple[str, ...]]
    running_status: ClassVar[str]

    def __init__(
        self, table: Table, id_column: str, serialize_time: Callable[[datetime], object]
    ) -> None:
        self._table = table
        self._id: Column[Any] = table.c[id_column]
        self._serialize_time = serialize_time

    def build_query(self, job_id: str) -> Select[Any]:
        return select(self._table).where(self._id == job_id)

    def build_pending_query(self) -> Select[Any]:
        table = self._table
        return (
            select(table).where(table.c.status.in_(self.live_statuses)).order_by(table.c.sequence)
        )

    def build_dispatch_claim(self, job_id: str, workflow_id: str) -> Update:
        table = self._table
        return (
            table.update()
            .where(self._id == job_id, table.c.workflow_id.is_(None))
            .values(workflow_id=validate_storable_text(workflow_id))
        )

    def build_redispatch(self, job_id: str, held_by: str, workflow_id: str) -> Update:
        table = self._table
        return (
            table.update()
            .where(
                self._id == job_id,
                table.c.workflow_id == held_by,
                table.c.status.in_(self.live_statuses),
            )
            .values(workflow_id=validate_storable_text(workflow_id))
        )

    def build_start(self, job_id: str) -> Update:
        # A redelivered start must not move the time the job first started.
        started_at = func.coalesce(self._table.c.started_at, self.build_now())
        return self.build_advance(job_id, {"status": self.running_status, "started_at": started_at})

    def build_advance(self, job_id: str, values: dict[str, Any]) -> Update:
        table = self._table
        return (
            table.update()
            .where(self._id == job_id, table.c.status.in_(self.live_statuses))
            .values(**values)
        )

    def build_now(self) -> object:
        return self._serialize_time(datetime.now(UTC))
