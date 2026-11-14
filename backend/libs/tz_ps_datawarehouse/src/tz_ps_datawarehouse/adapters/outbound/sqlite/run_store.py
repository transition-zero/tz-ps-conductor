"""Every state change is one guarded UPDATE, never a read then a write: pysqlite emits
BEGIN before DML only, so a SELECT inside ``engine.begin()`` runs outside the
transaction and a read-modify-write here would be last-write-wins across processes.
"""

from __future__ import annotations

import json
import logging
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import Connection, Insert, func, literal, select, true
from sqlalchemy.exc import IntegrityError
from tz_ps_models import (
    Job,
    JobAttempt,
    JobStatus,
    LogLine,
    Outcome,
    RecordResult,
    Run,
    RunLog,
    RunMeasurements,
    RunView,
    VersionId,
    validate_storable_text,
)
from tz_ps_models.run import validate_a_pinned_version
from tz_ps_ports import set_log_context

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._run_log_statements import (
    LoggedAttempt,
    RunLogStatements,
    RunLogTables,
)
from tz_ps_datawarehouse.adapters.outbound._run_records import (
    build_job,
    build_job_attempt,
    build_log_line,
    build_run,
    build_run_request,
    build_run_view,
    log_the_submission,
    report_refused_dispatch,
    report_refused_outcome,
    serialize_model,
)
from tz_ps_datawarehouse.adapters.outbound._run_statements import (
    LIVE_STATUSES,
    NewRun,
    RunClosing,
    RunStatements,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_engine, migrate
from tz_ps_datawarehouse.adapters.outbound.sqlite._schema import (
    JOBS,
    RUN_LOG_LINES,
    RUN_LOG_RESTARTS,
    RUNS,
)
from tz_ps_datawarehouse.errors import (
    EmptyIdempotencyKeyError,
    IdempotencyConflictError,
    RunNotFoundError,
    UnknownJobError,
)
from tz_ps_datawarehouse.log_cap import LogCap
from tz_ps_datawarehouse.run_store import DurableRunStore, RunFilter, RunRequest, RunSubmission

logger = logging.getLogger(__name__)


def _serialize_time(at: datetime) -> str:
    return at.astimezone(UTC).isoformat()


_STATEMENTS = RunStatements(RUNS, JOBS, _serialize_time)

_DEFAULT_LOG_CAP = LogCap()

_LOG_STATEMENTS = RunLogStatements(
    RunLogTables(RUN_LOG_LINES, RUN_LOG_RESTARTS), datetime.isoformat
)

_APPENDED_FIELDS = ("at", "source", "text")


class SqliteRunStore(DurableRunStore):
    def __init__(self, url: str, log_cap: LogCap = _DEFAULT_LOG_CAP) -> None:
        self._engine = build_engine(url)
        self._log_cap = log_cap
        migrate(self._engine)

    def submit(
        self,
        request: RunRequest,
        *,
        idempotency_key: str | None = None,
        workflow_run_id: str | None = None,
    ) -> RunSubmission:
        validate_a_pinned_version(request.input)
        if idempotency_key == "":
            raise_logged(logger, EmptyIdempotencyKeyError())
        if idempotency_key is not None:
            validate_storable_text(idempotency_key)
        if workflow_run_id is not None:
            validate_storable_text(workflow_run_id)
        new = NewRun(uuid.uuid4().hex, request, idempotency_key, workflow_run_id)
        if idempotency_key is None:
            return self._create_run(new)
        replayed = self._find_replayed_submission(idempotency_key, request)
        return replayed if replayed is not None else self._submit_keyed_run(new)

    def _submit_keyed_run(self, new: NewRun) -> RunSubmission:
        """Take the key, or yield to whoever took it between our read and our insert."""
        assert new.idempotency_key is not None
        try:
            return self._create_run(new)
        except IntegrityError:
            replayed = self._find_replayed_submission(new.idempotency_key, new.request)
            if replayed is None:
                raise
            return replayed

    def _find_replayed_submission(
        self, idempotency_key: str, request: RunRequest
    ) -> RunSubmission | None:
        with self._engine.connect() as connection:
            row = connection.execute(
                _STATEMENTS.build_claimed_run_query(idempotency_key)
            ).one_or_none()
            if row is None:
                return None
            if build_run_request(row) != request:
                raise_logged(logger, IdempotencyConflictError(idempotency_key))
            # one_or_none: a delete between the two reads leaves the key free, and a fresh
            # submission is the right answer.
            job_id: str | None = connection.execute(
                _STATEMENTS.build_first_job_id_query(row.run_id)
            ).scalar_one_or_none()
            if job_id is None:
                return None
        with set_log_context(run=row.run_id, job=job_id):
            logger.info("run %r answered a replayed idempotency key", row.run_id)
        return RunSubmission(run_id=row.run_id, job_id=job_id, is_new=False)

    def _create_run(self, new: NewRun) -> RunSubmission:
        job_id = uuid.uuid4().hex
        with self._engine.begin() as connection:
            _create_run_row(connection, new)
            _create_job_row(connection, new.run_id, job_id)
        submission = RunSubmission(run_id=new.run_id, job_id=job_id, is_new=True)
        with set_log_context(run=new.run_id, job=job_id):
            log_the_submission(logger, submission, new.request.input)
        return submission

    def get(self, run_id: str) -> Run:
        with self._engine.connect() as connection:
            run = self._get_run(connection, run_id)
        logger.debug("read run %r", run_id)
        return run

    def find_run_by_idempotency_key(self, idempotency_key: str) -> Run | None:
        validate_storable_text(idempotency_key)
        with self._engine.connect() as connection:
            row = connection.execute(
                _STATEMENTS.build_claimed_run_query(idempotency_key)
            ).one_or_none()
        return None if row is None else build_run(row)

    def get_view(self, run_id: str) -> RunView:
        statement = _STATEMENTS.build_run_view_query(run_id)
        with self._engine.connect() as connection:
            row = connection.execute(statement).one_or_none()
        if row is None:
            raise_logged(logger, RunNotFoundError(run_id))
        logger.debug("read run %r with its latest attempt", run_id)
        return build_run_view(row)

    def exists(self, run_id: str) -> bool:
        with self._engine.connect() as connection:
            row = connection.execute(_STATEMENTS.build_run_id_query(run_id)).one_or_none()
        return row is not None

    def create_job(self, run_id: str) -> str:
        job_id = uuid.uuid4().hex
        with self._engine.begin() as connection:
            _create_job_row(connection, run_id, job_id)
        logger.info("created job %r for run %r", job_id, run_id)
        return job_id

    def get_job(self, job_id: str) -> Job:
        with self._engine.connect() as connection:
            job = self._get_job(connection, job_id)
        logger.debug("read job %r", job_id)
        return job

    def has_job(self, job_id: str) -> bool:
        with self._engine.connect() as connection:
            row = connection.execute(_STATEMENTS.build_job_id_query(job_id)).one_or_none()
        return row is not None

    def get_latest_job(self, run_id: str) -> Job:
        with self._engine.connect() as connection:
            row = connection.execute(_STATEMENTS.build_latest_job_query(run_id)).one_or_none()
        if row is None:
            raise_logged(logger, RunNotFoundError(run_id))
        logger.debug("read the latest attempt at run %r", run_id)
        return build_job(row)

    def mark_running(self, job_id: str) -> JobStatus:
        with self._engine.begin() as connection:
            if not connection.execute(_STATEMENTS.build_job_start(job_id)).rowcount:
                # A late or redelivered 'started' must not resurrect a finished job.
                return self._get_job(connection, job_id).status
        logger.debug("job %r is running", job_id)
        return JobStatus.RUNNING

    def mark_publishing(self, job_id: str) -> JobStatus:
        with self._engine.begin() as connection:
            if connection.execute(_STATEMENTS.build_publish_mark(job_id)).rowcount:
                logger.info("job %r is publishing its results", job_id)
            return self._get_job(connection, job_id).status

    def mark_cancelled(self, job_id: str) -> JobStatus:
        with self._engine.begin() as connection:
            if connection.execute(_STATEMENTS.build_job_cancel(job_id)).rowcount:
                closing = RunClosing(is_finished=False, output_version_id=None, measurements=None)
                connection.execute(_STATEMENTS.build_run_close(job_id, closing))
                logger.info("job %r is cancelled", job_id)
            return self._get_job(connection, job_id).status

    def record_outcome(
        self,
        job_id: str,
        outcome: Outcome,
        *,
        output_version_id: VersionId | None = None,
        measurements: RunMeasurements | None = None,
    ) -> RecordResult:
        values = {
            "status": outcome.status.value,
            "outcome_json": serialize_model(outcome),
            "finished_at": _serialize_time(datetime.now(UTC)),
        }
        with self._engine.begin() as connection:
            if not _update_live_job(connection, job_id, values):
                return report_refused_outcome(self._get_job(connection, job_id), outcome)
            closing = RunClosing(
                outcome.is_success, output_version_id, measurements, outcome.warnings
            )
            connection.execute(_STATEMENTS.build_run_close(job_id, closing))
        logger.info("job %r finished %s", job_id, outcome.status.value)
        return RecordResult.APPLIED

    def append_log(self, job_id: str, attempt: int, lines: Sequence[LogLine]) -> None:
        with self._engine.begin() as connection:
            logged = LoggedAttempt(self._get_job(connection, job_id).run_id, job_id, attempt)
            written = connection.execute(_build_append_to_a_live_job(logged, lines)).rowcount
            if written:
                _discard_the_lines_past_the_cap(connection, logged, self._log_cap)
        logger.debug(
            "logged %d of %d lines for job %r attempt %d", written, len(lines), job_id, attempt
        )

    def restart_log(self, job_id: str, attempt: int) -> None:
        with self._engine.begin() as connection:
            logged = LoggedAttempt(self._get_job(connection, job_id).run_id, job_id, attempt)
            dropped = connection.execute(_LOG_STATEMENTS.build_attempt_delete(logged)).rowcount
            if dropped:
                connection.execute(_LOG_STATEMENTS.build_restart_marker_insert(logged))
                _record_a_restart(connection, logged)
        logger.info(
            "restarted the log of job %r attempt %d: %d lines dropped", job_id, attempt, dropped
        )

    def read_log(
        self,
        run_id: str,
        *,
        after: int | None = None,
        limit: int,
        attempt: JobAttempt | None = None,
    ) -> RunLog:
        with self._engine.connect() as connection:
            # One snapshot for the lines and the restart count: a restart committed
            # between the two reads would tag the lines it dropped with its new count.
            connection.exec_driver_sql("BEGIN")
            self._get_run(connection, run_id)
            chosen = attempt if attempt is not None else _find_latest_attempt(connection, run_id)
            if chosen is None:
                return RunLog(attempt=None, lines=[])
            window = _LOG_STATEMENTS.build_window_query(run_id, chosen, after, limit)
            rows = list(connection.execute(window))
            restarts = _read_restart_count(connection, chosen)
        lines = sorted((build_log_line(row) for row in rows), key=lambda line: line.seq)
        logger.debug("read %d log lines of run %r", len(lines), run_id)
        return RunLog(attempt=chosen._replace(restart=restarts), lines=lines)

    def record_dispatch(self, job_id: str, workflow_id: str) -> RecordResult:
        with self._engine.begin() as connection:
            claim = _STATEMENTS.build_dispatch_claim(job_id, workflow_id)
            if not connection.execute(claim).rowcount:
                return report_refused_dispatch(self._get_job(connection, job_id))
        logger.info("job %r dispatched as workflow %r", job_id, workflow_id)
        return RecordResult.APPLIED

    def list_pending_dispatches(self) -> list[Job]:
        with self._engine.connect() as connection:
            rows = connection.execute(_STATEMENTS.build_pending_dispatches_query())
            dispatches = [build_job(row) for row in rows]
        logger.debug("listed pending dispatches: %d found", len(dispatches))
        return dispatches

    # Anything annotated `list[...]` must sit above `def list`, here and in every
    # implementer: after it, `list` in an annotation resolves to the method.
    def list_jobs(self, run_id: str | None = None) -> list[Job]:
        with self._engine.connect() as connection:
            rows = connection.execute(_STATEMENTS.build_jobs_query(run_id))
            jobs = [build_job(row) for row in rows]
        logger.debug("listed jobs: %d found", len(jobs))
        return jobs

    def list(
        self, filter: RunFilter | None = None, *, offset: int = 0, limit: int | None = None
    ) -> list[RunView]:
        statement = (
            _STATEMENTS.build_runs_with_their_latest_job_query(filter).offset(offset).limit(limit)
        )
        with self._engine.connect() as connection:
            views = [build_run_view(row) for row in connection.execute(statement)]
        logger.debug("listed runs: %d found", len(views))
        return views

    def read_count(self, filter: RunFilter | None = None) -> int:
        statement = _STATEMENTS.build_run_count_query(filter)
        with self._engine.connect() as connection:
            return int(connection.execute(statement).scalar_one())

    def delete(self, run_id: str) -> None:
        with self._engine.begin() as connection:
            self._get_run(connection, run_id)
            job_ids = list(connection.execute(_STATEMENTS.build_job_ids_query(run_id)).scalars())
            connection.execute(_LOG_STATEMENTS.build_restarts_delete(job_ids))
            connection.execute(_LOG_STATEMENTS.build_run_lines_delete(run_id))
            connection.execute(_STATEMENTS.build_jobs_delete(run_id))
            connection.execute(_STATEMENTS.build_run_delete(run_id))
        logger.info("deleted run %r", run_id)

    def _get_run(self, connection: Connection, run_id: str) -> Run:
        row = connection.execute(_STATEMENTS.build_run_query(run_id)).one_or_none()
        if row is None:
            raise_logged(logger, RunNotFoundError(run_id))
        return build_run(row)

    def _get_job(self, connection: Connection, job_id: str) -> Job:
        row = connection.execute(_STATEMENTS.build_job_query(job_id)).one_or_none()
        if row is None:
            raise_logged(logger, UnknownJobError(job_id))
        return build_job(row)


def _build_append_to_a_live_job(logged: LoggedAttempt, lines: Sequence[LogLine]) -> Insert:
    """One statement, so a line that arrives after the job ended is not kept."""
    appended = func.json_each(_serialize_appended_lines(lines)).table_valued("key", "value")
    rows = (
        select(
            JOBS.c.run_id,
            JOBS.c.job_id,
            literal(logged.attempt),
            *(func.json_extract(appended.c.value, f"$.{name}") for name in _APPENDED_FIELDS),
        )
        .select_from(JOBS.join(appended, true()))
        .where(JOBS.c.job_id == logged.job_id, JOBS.c.status.in_(LIVE_STATUSES))
        .order_by(appended.c.key)
    )
    return RUN_LOG_LINES.insert().from_select(
        ["run_id", "job_id", "attempt", *_APPENDED_FIELDS], rows
    )


def _serialize_appended_lines(lines: Sequence[LogLine]) -> str:
    return json.dumps(
        [
            {"at": line.at.isoformat(), "source": line.source.value, "text": line.text}
            for line in lines
        ]
    )


def _create_run_row(connection: Connection, run: NewRun) -> None:
    connection.execute(_STATEMENTS.build_run_insert(run))


def _record_a_restart(connection: Connection, logged: LoggedAttempt) -> None:
    """Call inside the transaction that drops the attempt's lines, which holds SQLite's one
    write lock, so no other restart writes between the update and the insert."""
    if not connection.execute(_LOG_STATEMENTS.build_restart_count_update(logged)).rowcount:
        connection.execute(_LOG_STATEMENTS.build_first_restart_insert(logged))


def _read_restart_count(connection: Connection, attempt: JobAttempt) -> int:
    count = connection.execute(_LOG_STATEMENTS.build_restart_count_query(attempt)).scalar()
    return count or 0


def _find_latest_attempt(connection: Connection, run_id: str) -> JobAttempt | None:
    latest = connection.execute(_LOG_STATEMENTS.build_latest_attempt_query(run_id))
    return build_job_attempt(latest.one_or_none())


def _discard_the_lines_past_the_cap(
    connection: Connection, logged: LoggedAttempt, cap: LogCap
) -> None:
    """Runs after the append's insert, so its reads see this transaction's write lock and
    no other writer's lines can land between them.

    A later drop takes the lines after the marker and adds to its count.
    """
    total = connection.execute(_LOG_STATEMENTS.build_kept_count_query(logged)).scalar_one()
    excess = total - cap.head_lines - cap.tail_lines
    if excess <= 0:
        return
    dropped_lines = _LOG_STATEMENTS.build_dropped_lines(logged, cap.head_lines, excess)
    first_dropped = connection.execute(
        _LOG_STATEMENTS.build_first_dropped_query(dropped_lines)
    ).scalar_one()
    connection.execute(_LOG_STATEMENTS.build_dropped_delete(dropped_lines))
    marker = connection.execute(_LOG_STATEMENTS.build_drop_marker_query(logged)).one_or_none()
    if marker is None:
        connection.execute(_LOG_STATEMENTS.build_drop_marker_insert(logged, first_dropped, excess))
        return
    connection.execute(
        _LOG_STATEMENTS.build_drop_marker_update(marker.seq, marker.dropped + excess)
    )


def _create_job_row(connection: Connection, run_id: str, job_id: str) -> None:
    connection.execute(_STATEMENTS.build_job_insert(run_id, job_id))


def _update_live_job(connection: Connection, job_id: str, values: dict[str, Any]) -> bool:
    return bool(connection.execute(_STATEMENTS.build_job_advance(job_id, values)).rowcount)
