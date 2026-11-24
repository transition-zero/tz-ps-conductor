"""The solver log's statements, over the ``run_log_lines`` table of either database."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from datetime import UTC, datetime
from typing import Any, NamedTuple

from sqlalchemy import (
    ColumnElement,
    Delete,
    Insert,
    Select,
    Subquery,
    Table,
    Update,
    func,
    select,
)
from tz_ps_models import JobAttempt, LogLine, LogSource

RESTART_TEXT = "The attempt restarted after a recovery; the lines it wrote before were dropped."


class LoggedAttempt(NamedTuple):
    run_id: str
    job_id: str
    attempt: int


class RunLogTables(NamedTuple):
    lines: Table
    restarts: Table


class RunLogStatements:
    """``serialize_time`` answers a time in the form the database's ``at`` column takes."""

    def __init__(self, tables: RunLogTables, serialize_time: Callable[[datetime], object]) -> None:
        self._lines = tables.lines
        self._restarts = tables.restarts
        self._serialize_time = serialize_time

    def build_lines_insert(self, logged: LoggedAttempt, lines: Sequence[LogLine]) -> Insert:
        return self._lines.insert().values([self._serialize_line(logged, line) for line in lines])

    def build_attempt_delete(self, logged: LoggedAttempt) -> Delete:
        return self._lines.delete().where(*self._build_columns_naming(logged))

    def build_run_lines_delete(self, run_id: str) -> Delete:
        return self._lines.delete().where(self._lines.c.run_id == run_id)

    def build_restarts_delete(self, job_ids: Sequence[str]) -> Delete:
        """The restart marks are keyed by job, so a run's are reached through its jobs."""
        return self._restarts.delete().where(self._restarts.c.job_id.in_(job_ids))

    def build_restart_marker_insert(self, logged: LoggedAttempt) -> Insert:
        restart = LogLine(at=datetime.now(UTC), source=LogSource.CONDUCTOR, text=RESTART_TEXT)
        return self._lines.insert().values(self._serialize_line(logged, restart))

    def build_restart_count_update(self, logged: LoggedAttempt) -> Update:
        """Changes no row before the attempt's first restart, which
        ``build_first_restart_insert`` then writes."""
        restarts = self._restarts
        return (
            restarts.update()
            .where(restarts.c.job_id == logged.job_id, restarts.c.attempt == logged.attempt)
            .values(restart=restarts.c.restart + 1)
        )

    def build_first_restart_insert(self, logged: LoggedAttempt) -> Insert:
        return self._restarts.insert().values(
            job_id=logged.job_id, attempt=logged.attempt, restart=1
        )

    def build_restart_count_query(self, attempt: JobAttempt) -> Select[Any]:
        restarts = self._restarts
        return select(restarts.c.restart).where(
            restarts.c.job_id == attempt.job_id, restarts.c.attempt == attempt.attempt
        )

    def build_latest_attempt_query(self, run_id: str) -> Select[Any]:
        lines = self._lines
        return (
            select(lines.c.job_id, lines.c.attempt)
            .where(lines.c.run_id == run_id)
            .order_by(lines.c.seq.desc())
            .limit(1)
        )

    def build_window_query(
        self, run_id: str, attempt: JobAttempt, after: int | None, limit: int
    ) -> Select[Any]:
        """Without a cursor the newest lines are taken, so the caller puts them back in order."""
        lines = self._lines
        logged = LoggedAttempt(run_id, attempt.job_id, attempt.attempt)
        statement = select(lines).where(
            lines.c.run_id == run_id, *self._build_columns_naming(logged)
        )
        if after is None:
            return statement.order_by(lines.c.seq.desc()).limit(limit)
        return statement.where(lines.c.seq > after).order_by(lines.c.seq).limit(limit)

    def build_kept_count_query(self, logged: LoggedAttempt) -> Select[Any]:
        return select(func.count()).select_from(self._build_kept_lines(logged).subquery())

    def build_dropped_lines(self, logged: LoggedAttempt, head_lines: int, excess: int) -> Subquery:
        kept = self._build_kept_lines(logged)
        return kept.order_by(self._lines.c.seq).offset(head_lines).limit(excess).subquery()

    def build_first_dropped_query(self, dropped: Subquery) -> Select[Any]:
        return select(func.min(dropped.c.seq))

    def build_dropped_delete(self, dropped: Subquery) -> Delete:
        return self._lines.delete().where(self._lines.c.seq.in_(select(dropped.c.seq)))

    def build_drop_marker_query(self, logged: LoggedAttempt) -> Select[Any]:
        lines = self._lines
        return select(lines.c.seq, lines.c.dropped).where(
            *self._build_columns_naming(logged), lines.c.dropped.is_not(None)
        )

    def build_drop_marker_insert(self, logged: LoggedAttempt, seq: int, dropped: int) -> Insert:
        """The marker takes the ``seq`` of the first line dropped, which keeps it between the
        head and the tail."""
        return self._lines.insert().values(
            seq=seq,
            run_id=logged.run_id,
            job_id=logged.job_id,
            attempt=logged.attempt,
            at=self._serialize_time(datetime.now(UTC)),
            source=LogSource.CONDUCTOR.value,
            text=_build_drop_text(dropped),
            dropped=dropped,
        )

    def build_drop_marker_update(self, seq: int, dropped: int) -> Update:
        lines = self._lines
        return (
            lines.update()
            .where(lines.c.seq == seq)
            .values(dropped=dropped, text=_build_drop_text(dropped))
        )

    def _build_kept_lines(self, logged: LoggedAttempt) -> Select[Any]:
        lines = self._lines
        return select(lines.c.seq).where(
            *self._build_columns_naming(logged), lines.c.dropped.is_(None)
        )

    def _build_columns_naming(self, logged: LoggedAttempt) -> list[ColumnElement[bool]]:
        lines = self._lines
        return [lines.c.job_id == logged.job_id, lines.c.attempt == logged.attempt]

    def _serialize_line(self, logged: LoggedAttempt, line: LogLine) -> dict[str, Any]:
        return {
            "run_id": logged.run_id,
            "job_id": logged.job_id,
            "attempt": logged.attempt,
            "at": self._serialize_time(line.at),
            "source": line.source.value,
            "text": line.text,
            "dropped": None,
        }


def _build_drop_text(dropped: int) -> str:
    noun = "line" if dropped == 1 else "lines"
    return f"[{dropped} {noun} dropped here to keep the log within its cap]"
