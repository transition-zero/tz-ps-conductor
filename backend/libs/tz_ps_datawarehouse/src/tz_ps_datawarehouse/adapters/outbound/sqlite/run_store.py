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
from typing import Any, cast

from sqlalchemy import (
    ColumnElement,
    Connection,
    Insert,
    Row,
    ScalarSelect,
    Select,
    and_,
    false,
    func,
    literal,
    or_,
    select,
    true,
)
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.exc import IntegrityError
from tz_ps_models import (
    ExtendedFloat,
    FailureReason,
    Job,
    JobAttempt,
    JobStatus,
    LogLine,
    LogSource,
    NetworkRef,
    Outcome,
    RecordResult,
    Run,
    RunLog,
    RunLogLine,
    RunMeasurements,
    RunView,
    VersionId,
)
from tz_ps_models.run import validate_a_pinned_version
from tz_ps_models.values import normalise_extended_float
from tz_ps_ports import set_log_context

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_engine, migrate
from tz_ps_datawarehouse.adapters.outbound.sqlite._records import (
    parse_model_or_none,
    serialize_model,
)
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
from tz_ps_datawarehouse.run_store import (
    DurableRunStore,
    RunFilter,
    RunNameSpan,
    RunRequest,
    RunSubmission,
)

logger = logging.getLogger(__name__)

_LIVE_STATUSES = [status.value for status in JobStatus if not status.is_terminal]

_LATEST_JOB = JOBS.alias("latest_job")

# The stored value stays in the log, not on the wire, matching how an unmapped error is
# reported.
_UNREADABLE_DETAIL = "the stored outcome could not be read"

_DEFAULT_LOG_CAP = LogCap()

_APPENDED_FIELDS = ("at", "source", "text")

_RESTART_TEXT = "The attempt restarted after a recovery; the lines it wrote before were dropped."


class SqliteRunStore(DurableRunStore):
    def __init__(self, url: str, log_cap: LogCap = _DEFAULT_LOG_CAP) -> None:
        self._engine = build_engine(url)
        self._log_cap = log_cap
        migrate(self._engine)

    def submit(self, request: RunRequest, *, idempotency_key: str | None = None) -> RunSubmission:
        validate_a_pinned_version(request.network)
        if idempotency_key == "":
            raise_logged(logger, EmptyIdempotencyKeyError())
        if idempotency_key is None:
            return self._create_run(request, None)
        replayed = self._replay(idempotency_key, request)
        return replayed if replayed is not None else self._claim(idempotency_key, request)

    def _claim(self, idempotency_key: str, request: RunRequest) -> RunSubmission:
        """Take the key, or yield to whoever took it between our read and our insert."""
        try:
            return self._create_run(request, idempotency_key)
        except IntegrityError:
            replayed = self._replay(idempotency_key, request)
            if replayed is None:
                raise
            return replayed

    def _replay(self, idempotency_key: str, request: RunRequest) -> RunSubmission | None:
        with self._engine.connect() as connection:
            row = connection.execute(
                select(RUNS).where(RUNS.c.idempotency_key == idempotency_key)
            ).one_or_none()
            if row is None:
                return None
            if _build_run_request(row) != request:
                raise_logged(logger, IdempotencyConflictError(idempotency_key))
            job_id: str = connection.execute(
                select(JOBS.c.job_id)
                .where(JOBS.c.run_id == row.run_id)
                .order_by(JOBS.c.sequence)
                .limit(1)
            ).scalar_one()
        with set_log_context(run=row.run_id, job=job_id):
            logger.info("run %r answered a replayed idempotency key", row.run_id)
        return RunSubmission(run_id=row.run_id, job_id=job_id, is_new=False)

    def _create_run(self, request: RunRequest, idempotency_key: str | None) -> RunSubmission:
        run_id = uuid.uuid4().hex
        job_id = uuid.uuid4().hex
        with self._engine.begin() as connection:
            _create_run_row(connection, run_id, request, idempotency_key)
            _create_job_row(connection, run_id, job_id)
        with set_log_context(run=run_id, job=job_id):
            _log_the_submission(run_id, job_id, request.network)
        return RunSubmission(run_id=run_id, job_id=job_id, is_new=True)

    def get(self, run_id: str) -> Run:
        with self._engine.connect() as connection:
            run = self._get_run(connection, run_id)
        logger.debug("read run %r", run_id)
        return run

    def get_view(self, run_id: str) -> RunView:
        statement = _build_runs_with_their_latest_job_query().where(RUNS.c.run_id == run_id)
        with self._engine.connect() as connection:
            row = connection.execute(statement).one_or_none()
        if row is None:
            raise_logged(logger, RunNotFoundError(run_id))
        logger.debug("read run %r with its latest attempt", run_id)
        return _build_run_view(row)

    def exists(self, run_id: str) -> bool:
        with self._engine.connect() as connection:
            row = connection.execute(
                select(RUNS.c.run_id).where(RUNS.c.run_id == run_id)
            ).one_or_none()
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
            row = connection.execute(
                select(JOBS.c.job_id).where(JOBS.c.job_id == job_id)
            ).one_or_none()
        return row is not None

    def get_latest_job(self, run_id: str) -> Job:
        statement = (
            select(JOBS).where(JOBS.c.run_id == run_id).order_by(JOBS.c.sequence.desc()).limit(1)
        )
        with self._engine.connect() as connection:
            row = connection.execute(statement).one_or_none()
        if row is None:
            raise_logged(logger, RunNotFoundError(run_id))
        logger.debug("read the latest attempt at run %r", run_id)
        return _build_job(row)

    def mark_running(self, job_id: str) -> JobStatus:
        with self._engine.begin() as connection:
            # A redelivered 'started' must not move the time the job first started.
            started = func.coalesce(JOBS.c.started_at, _build_now_timestamp())
            running = {"status": JobStatus.RUNNING.value, "started_at": started}
            if not _advance(connection, job_id, running):
                # A late or redelivered 'started' must not resurrect a finished job.
                return self._get_job(connection, job_id).status
        logger.debug("job %r is running", job_id)
        return JobStatus.RUNNING

    def mark_publishing(self, job_id: str) -> JobStatus:
        with self._engine.begin() as connection:
            started = func.coalesce(JOBS.c.version_write_started_at, _build_now_timestamp())
            if _advance(connection, job_id, {"version_write_started_at": started}):
                logger.info("job %r is publishing its results", job_id)
            return self._get_job(connection, job_id).status

    def mark_cancelled(self, job_id: str) -> JobStatus:
        cancelled = {
            "status": JobStatus.CANCELLED.value,
            "outcome_json": serialize_model(Outcome.build_cancelled()),
            "finished_at": _build_now_timestamp(),
        }
        with self._engine.begin() as connection:
            if _advance(connection, job_id, cancelled, JOBS.c.version_write_started_at.is_(None)):
                _close_the_run_of_job(
                    connection, job_id, finished=False, output_version_id=None, measurements=None
                )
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
            "finished_at": _build_now_timestamp(),
        }
        with self._engine.begin() as connection:
            if not _advance(connection, job_id, values):
                return _report_refused_outcome(self._get_job(connection, job_id), outcome)
            _close_the_run_of_job(
                connection,
                job_id,
                finished=outcome.is_success,
                output_version_id=output_version_id,
                measurements=measurements,
            )
        logger.info("job %r finished %s", job_id, outcome.status.value)
        return RecordResult.APPLIED

    def append_log(self, job_id: str, attempt: int, lines: Sequence[LogLine]) -> None:
        with self._engine.begin() as connection:
            run_id = self._get_job(connection, job_id).run_id
            append = _build_append_to_a_live_job(job_id, attempt, lines)
            written = connection.execute(append).rowcount
            if written:
                _drop_the_lines_past_the_cap(connection, run_id, job_id, attempt, self._log_cap)
        logger.debug(
            "logged %d of %d lines for job %r attempt %d", written, len(lines), job_id, attempt
        )

    def restart_log(self, job_id: str, attempt: int) -> None:
        with self._engine.begin() as connection:
            run_id = self._get_job(connection, job_id).run_id
            dropped = connection.execute(
                RUN_LOG_LINES.delete().where(*_build_columns_naming_attempt(job_id, attempt))
            ).rowcount
            if dropped:
                _count_a_restart(connection, job_id, attempt)
                restart = LogLine(
                    at=datetime.now(UTC), source=LogSource.COMPOSER, text=_RESTART_TEXT
                )
                connection.execute(
                    RUN_LOG_LINES.insert().values(
                        **_serialize_log_line(run_id, job_id, attempt, restart)
                    )
                )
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
            statement = select(RUN_LOG_LINES).where(
                RUN_LOG_LINES.c.run_id == run_id,
                *_build_columns_naming_attempt(chosen.job_id, chosen.attempt),
            )
            rows = list(connection.execute(_build_log_window(statement, after, limit)))
            restarts = _count_the_restarts(connection, chosen)
        lines = sorted((_build_log_line(row) for row in rows), key=lambda line: line.seq)
        logger.debug("read %d log lines of run %r", len(lines), run_id)
        return RunLog(attempt=chosen._replace(restart=restarts), lines=lines)

    def record_dispatch(self, job_id: str, workflow_id: str) -> RecordResult:
        with self._engine.begin() as connection:
            if not _claim_dispatch(connection, job_id, workflow_id):
                return _report_refused_dispatch(self._get_job(connection, job_id))
        logger.info("job %r dispatched as workflow %r", job_id, workflow_id)
        return RecordResult.APPLIED

    def list_pending_dispatches(self) -> list[Job]:
        with self._engine.connect() as connection:
            rows = connection.execute(
                select(JOBS).where(JOBS.c.status.in_(_LIVE_STATUSES)).order_by(JOBS.c.sequence)
            )
            dispatches = [_build_job(row) for row in rows]
        logger.debug("listed pending dispatches: %d found", len(dispatches))
        return dispatches

    # Anything annotated `list[...]` must sit above `def list`, here and in every
    # implementer: after it, `list` in an annotation resolves to the method.
    def list_jobs(self, run_id: str | None = None) -> list[Job]:
        statement = select(JOBS).order_by(JOBS.c.sequence)
        if run_id is not None:
            statement = statement.where(JOBS.c.run_id == run_id)
        with self._engine.connect() as connection:
            jobs = [_build_job(row) for row in connection.execute(statement)]
        logger.debug("listed jobs: %d found", len(jobs))
        return jobs

    def list(
        self, filter: RunFilter | None = None, *, offset: int = 0, limit: int | None = None
    ) -> list[RunView]:
        statement = (
            _build_runs_with_their_latest_job_query()
            .where(*_build_columns_naming(filter))
            .offset(offset)
            .limit(limit)
        )
        with self._engine.connect() as connection:
            views = [_build_run_view(row) for row in connection.execute(statement)]
        logger.debug("listed runs: %d found", len(views))
        return views

    def read_count(self, filter: RunFilter | None = None) -> int:
        statement = select(func.count()).select_from(RUNS).where(*_build_columns_naming(filter))
        with self._engine.connect() as connection:
            return int(connection.execute(statement).scalar_one())

    def _get_run(self, connection: Connection, run_id: str) -> Run:
        row = connection.execute(select(RUNS).where(RUNS.c.run_id == run_id)).one_or_none()
        if row is None:
            raise_logged(logger, RunNotFoundError(run_id))
        return _build_run(row)

    def _get_job(self, connection: Connection, job_id: str) -> Job:
        row = connection.execute(select(JOBS).where(JOBS.c.job_id == job_id)).one_or_none()
        if row is None:
            raise_logged(logger, UnknownJobError(job_id))
        return _build_job(row)


def _log_the_submission(run_id: str, job_id: str, network: NetworkRef | None) -> None:
    if network is None:
        logger.info("submitted run %r as job %r for a network never saved", run_id, job_id)
        return
    logger.info(
        "submitted run %r as job %r for network %r (project %r) at version %s",
        run_id,
        job_id,
        network.name,
        network.project,
        network.version_id,
    )


def _build_columns_naming_attempt(job_id: str, attempt: int) -> list[ColumnElement[bool]]:
    return [RUN_LOG_LINES.c.job_id == job_id, RUN_LOG_LINES.c.attempt == attempt]


def _count_a_restart(connection: Connection, job_id: str, attempt: int) -> None:
    upsert = sqlite_insert(RUN_LOG_RESTARTS).values(job_id=job_id, attempt=attempt, restart=1)
    connection.execute(
        upsert.on_conflict_do_update(
            index_elements=["job_id", "attempt"],
            set_={"restart": RUN_LOG_RESTARTS.c.restart + 1},
        )
    )


def _count_the_restarts(connection: Connection, attempt: JobAttempt) -> int:
    count = connection.execute(
        select(RUN_LOG_RESTARTS.c.restart).where(
            RUN_LOG_RESTARTS.c.job_id == attempt.job_id,
            RUN_LOG_RESTARTS.c.attempt == attempt.attempt,
        )
    ).scalar()
    return count or 0


def _build_append_to_a_live_job(job_id: str, attempt: int, lines: Sequence[LogLine]) -> Insert:
    """One statement, so a line that arrives after the job ended is not kept."""
    each = func.json_each(_serialize_appended_lines(lines)).table_valued("key", "value")
    rows = (
        select(
            JOBS.c.run_id,
            JOBS.c.job_id,
            literal(attempt),
            *(func.json_extract(each.c.value, f"$.{name}") for name in _APPENDED_FIELDS),
        )
        .select_from(JOBS.join(each, true()))
        .where(JOBS.c.job_id == job_id, JOBS.c.status.in_(_LIVE_STATUSES))
        .order_by(each.c.key)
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


def _serialize_log_line(run_id: str, job_id: str, attempt: int, line: LogLine) -> dict[str, Any]:
    return {
        "run_id": run_id,
        "job_id": job_id,
        "attempt": attempt,
        "at": line.at.isoformat(),
        "source": line.source.value,
        "text": line.text,
        "dropped": None,
    }


def _build_log_line(row: Row[Any]) -> RunLogLine:
    return RunLogLine(
        seq=row.seq,
        at=datetime.fromisoformat(row.at),
        source=LogSource(row.source),
        text=row.text,
    )


def _find_latest_attempt(connection: Connection, run_id: str) -> JobAttempt | None:
    row = connection.execute(
        select(RUN_LOG_LINES.c.job_id, RUN_LOG_LINES.c.attempt)
        .where(RUN_LOG_LINES.c.run_id == run_id)
        .order_by(RUN_LOG_LINES.c.seq.desc())
        .limit(1)
    ).one_or_none()
    return None if row is None else JobAttempt(job_id=row.job_id, attempt=row.attempt)


def _build_log_window(statement: Select[Any], after: int | None, limit: int) -> Select[Any]:
    """Without a cursor the newest lines are taken, so the caller puts them back in order."""
    if after is None:
        return statement.order_by(RUN_LOG_LINES.c.seq.desc()).limit(limit)
    return statement.where(RUN_LOG_LINES.c.seq > after).order_by(RUN_LOG_LINES.c.seq).limit(limit)


def _drop_the_lines_past_the_cap(
    connection: Connection, run_id: str, job_id: str, attempt: int, cap: LogCap
) -> None:
    """Runs after the append's insert, so its reads see this transaction's write lock and
    no other writer's lines can land between them.

    The first line dropped gives its ``seq`` to the marker, which keeps it between the
    head and the tail; a later drop takes the lines after it and adds to its count.
    """
    attempt_lines = _build_columns_naming_attempt(job_id, attempt)
    kept = select(RUN_LOG_LINES.c.seq).where(*attempt_lines, RUN_LOG_LINES.c.dropped.is_(None))
    total = connection.execute(select(func.count()).select_from(kept.subquery())).scalar_one()
    excess = total - cap.head_lines - cap.tail_lines
    if excess <= 0:
        return
    doomed = kept.order_by(RUN_LOG_LINES.c.seq).offset(cap.head_lines).limit(excess).subquery()
    first_dropped = connection.execute(select(func.min(doomed.c.seq))).scalar_one()
    connection.execute(RUN_LOG_LINES.delete().where(RUN_LOG_LINES.c.seq.in_(select(doomed.c.seq))))
    marker = connection.execute(
        select(RUN_LOG_LINES.c.seq, RUN_LOG_LINES.c.dropped).where(
            *attempt_lines, RUN_LOG_LINES.c.dropped.is_not(None)
        )
    ).one_or_none()
    if marker is None:
        _create_drop_marker(connection, first_dropped, run_id, job_id, attempt, excess)
        return
    dropped = marker.dropped + excess
    connection.execute(
        RUN_LOG_LINES.update()
        .where(RUN_LOG_LINES.c.seq == marker.seq)
        .values(dropped=dropped, text=_build_drop_text(dropped))
    )


def _create_drop_marker(
    connection: Connection, seq: int, run_id: str, job_id: str, attempt: int, dropped: int
) -> None:
    connection.execute(
        RUN_LOG_LINES.insert().values(
            seq=seq,
            run_id=run_id,
            job_id=job_id,
            attempt=attempt,
            at=_build_now_timestamp(),
            source=LogSource.COMPOSER.value,
            text=_build_drop_text(dropped),
            dropped=dropped,
        )
    )


def _build_drop_text(dropped: int) -> str:
    noun = "line" if dropped == 1 else "lines"
    return f"[{dropped} {noun} dropped here to keep the log within its cap]"


def _build_now_timestamp() -> str:
    return datetime.now(UTC).isoformat()


def _build_latest_job_id_query() -> ScalarSelect[Any]:
    """The id of the highest-sequence job of whichever RUNS row encloses this."""
    return (
        select(JOBS.c.job_id)
        .where(JOBS.c.run_id == RUNS.c.run_id)
        .order_by(JOBS.c.sequence.desc())
        .limit(1)
        .scalar_subquery()
    )


def _build_runs_with_their_latest_job_query() -> Select[Any]:
    """Only the job columns ``_build_attempt`` reads are selected, and the job's times under
    labels of their own: ``created_at``, ``finished_at`` and ``sequence`` are named by
    both tables, and a row cannot answer for two."""
    return (
        select(
            RUNS,
            _LATEST_JOB.c.job_id,
            _LATEST_JOB.c.status,
            _LATEST_JOB.c.outcome_json,
            _LATEST_JOB.c.workflow_id,
            _LATEST_JOB.c.started_at.label("job_started_at"),
            _LATEST_JOB.c.finished_at.label("job_finished_at"),
        )
        # The correlated subquery names JOBS as well, so the left side is stated rather
        # than inferred.
        .select_from(RUNS)
        .join(_LATEST_JOB, _LATEST_JOB.c.job_id == _build_latest_job_id_query())
        .order_by(RUNS.c.sequence.desc())
    )


def _build_columns_naming(filter: RunFilter | None) -> list[ColumnElement[bool]]:
    """A field left None is skipped rather than compared: a predicate for None renders as
    IS NULL, which would match only the runs of a model never saved."""
    if filter is None:
        return []
    named = {
        RUNS.c.network_project: filter.project,
        RUNS.c.network_name: filter.network,
        RUNS.c.network_version_id: filter.version_id,
    }
    columns = [column == value for column, value in named.items() if value is not None]
    if filter.spans is not None:
        columns.append(or_(false(), *(_build_columns_inside(span) for span in filter.spans)))
    return columns


def _build_columns_inside(span: RunNameSpan) -> ColumnElement[bool]:
    """``created_at`` is compared as text, which orders as time only because every stamp
    is written by ``_build_now_timestamp``'s UTC ``isoformat``."""
    columns = [RUNS.c.network_project == span.project]
    if span.network is not None:
        columns.append(RUNS.c.network_name == span.network)
    if span.created_from is not None:
        columns.append(RUNS.c.created_at >= span.created_from.astimezone(UTC).isoformat())
    if span.created_before is not None:
        columns.append(RUNS.c.created_at < span.created_before.astimezone(UTC).isoformat())
    return and_(*columns)


def _create_run_row(
    connection: Connection,
    run_id: str,
    request: RunRequest,
    idempotency_key: str | None,
) -> None:
    connection.execute(
        RUNS.insert().values(
            run_id=run_id,
            **_parse_network_columns(request.network),
            solve_params_json=json.dumps(dict(request.solve_params)),
            created_at=_build_now_timestamp(),
            finished_at=None,
            idempotency_key=idempotency_key,
        )
    )


def _create_job_row(connection: Connection, run_id: str, job_id: str) -> None:
    connection.execute(
        JOBS.insert().values(
            job_id=job_id,
            run_id=run_id,
            status=JobStatus.SUBMITTED.value,
            outcome_json=None,
            created_at=_build_now_timestamp(),
            started_at=None,
            finished_at=None,
            workflow_id=None,
        )
    )


def _close_the_run_of_job(
    connection: Connection,
    job_id: str,
    *,
    finished: bool,
    output_version_id: VersionId | None,
    measurements: RunMeasurements | None,
) -> None:
    """One statement, so the run is stamped in the same transaction as the outcome.

    Only a success stamps ``finished_at``, but either outcome names the version it
    authored, because a failed run writes one too to carry its status. An attempt that
    authored none writes NULL rather than skipping the column: leaving it would report
    a later attempt's results as the version an earlier, failed one wrote. The
    measurements are written the same way, but only a success's are kept.
    """
    values: dict[str, Any] = {
        "output_version_id": None if output_version_id is None else str(output_version_id),
        **_serialize_measurements(measurements if finished else None),
    }
    if finished:
        values["finished_at"] = _build_now_timestamp()
    connection.execute(
        RUNS.update()
        .where(
            RUNS.c.run_id == select(JOBS.c.run_id).where(JOBS.c.job_id == job_id).scalar_subquery(),
            RUNS.c.finished_at.is_(None),
        )
        .values(**values)
    )


def _serialize_measurements(measurements: RunMeasurements | None) -> dict[str, Any]:
    if measurements is None:
        return {"objective": None, "solve_seconds": None}
    objective = measurements.objective
    return {
        "objective": None if objective is None else str(objective),
        "solve_seconds": measurements.solve_seconds,
    }


def _parse_objective(stored: str | None) -> ExtendedFloat | None:
    """Stored as ``str`` of a float or a sentinel, both of which ``float`` reads back."""
    if stored is None:
        return None
    return cast(ExtendedFloat, normalise_extended_float(float(stored)))


def _advance(
    connection: Connection,
    job_id: str,
    values: dict[str, Any],
    *guards: ColumnElement[bool],
) -> bool:
    return bool(
        connection.execute(
            JOBS.update()
            .where(JOBS.c.job_id == job_id, JOBS.c.status.in_(_LIVE_STATUSES), *guards)
            .values(**values)
        ).rowcount
    )


def _claim_dispatch(connection: Connection, job_id: str, workflow_id: str) -> bool:
    return bool(
        connection.execute(
            JOBS.update()
            .where(
                JOBS.c.job_id == job_id,
                JOBS.c.status.in_(_LIVE_STATUSES),
                JOBS.c.workflow_id.is_(None),
            )
            .values(workflow_id=workflow_id)
        ).rowcount
    )


def _report_refused_dispatch(job: Job) -> RecordResult:
    if job.status is JobStatus.CANCELLED:
        logger.info("job %r was cancelled before its dispatch", job.job_id)
        return RecordResult.CANCELLED
    if job.workflow_id is None:
        logger.info("job %r ended before its dispatch", job.job_id)
    else:
        logger.info("job %r is already dispatched as workflow %r", job.job_id, job.workflow_id)
    return RecordResult.DUPLICATE


def _report_refused_outcome(job: Job, outcome: Outcome) -> RecordResult:
    if outcome.status is job.status:
        return RecordResult.DUPLICATE
    if job.status is JobStatus.CANCELLED:
        logger.info(
            "job %r was cancelled; its %s outcome is dropped", job.job_id, outcome.status.value
        )
        return RecordResult.CANCELLED
    logger.error(
        "conflicting outcome for job %r: recorded %s, refused %s",
        job.job_id,
        job.status.value,
        outcome.status.value,
    )
    return RecordResult.CONFLICT


def _parse_network_columns(network: NetworkRef | None) -> dict[str, str | None]:
    if network is None:
        return {"network_project": None, "network_name": None, "network_version_id": None}
    return {
        "network_project": network.project,
        "network_name": network.name,
        "network_version_id": network.version_id,
    }


def _build_run(row: Row[Any]) -> Run:
    return Run(
        run_id=row.run_id,
        network=_build_network_ref(row),
        solve_params=json.loads(row.solve_params_json),
        created_at=row.created_at,
        finished_at=row.finished_at,
        output_version_id=(
            VersionId(row.output_version_id) if row.output_version_id is not None else None
        ),
        objective=_parse_objective(row.objective),
        solve_seconds=row.solve_seconds,
    )


def _build_run_view(row: Row[Any]) -> RunView:
    attempt = _build_attempt(row, started_at=row.job_started_at, finished_at=row.job_finished_at)
    return RunView(run=_build_run(row), latest_attempt=attempt)


def _build_run_request(row: Row[Any]) -> RunRequest:
    return RunRequest(
        network=_build_network_ref(row), solve_params=json.loads(row.solve_params_json)
    )


def _build_network_ref(row: Row[Any]) -> NetworkRef | None:
    if row.network_project is None:
        return None
    return NetworkRef(
        project=row.network_project,
        name=row.network_name,
        version_id=VersionId(row.network_version_id),
    )


def _build_job(row: Row[Any]) -> Job:
    return _build_attempt(row, started_at=row.started_at, finished_at=row.finished_at)


def _build_attempt(row: Row[Any], *, started_at: str | None, finished_at: str | None) -> Job:
    return Job(
        job_id=row.job_id,
        run_id=row.run_id,
        status=JobStatus(row.status),
        outcome=_build_outcome(row),
        started_at=_parse_timestamp(started_at),
        finished_at=_parse_timestamp(finished_at),
        workflow_id=row.workflow_id,
    )


def _parse_timestamp(stored: str | None) -> datetime | None:
    return None if stored is None else datetime.fromisoformat(stored)


def _build_outcome(row: Row[Any]) -> Outcome | None:
    if row.outcome_json is None:
        return None
    outcome = parse_model_or_none(Outcome, row.outcome_json, f"job {row.job_id!r}")
    return outcome if outcome is not None else _build_stand_in_outcome(JobStatus(row.status))


def _build_stand_in_outcome(status: JobStatus) -> Outcome | None:
    """The status column is authoritative: a failed or cancelled job still reports so,
    while a succeeded one has lost the reference to its results and can report none."""
    if status is JobStatus.CANCELLED:
        return Outcome.build_cancelled()
    if status is not JobStatus.FAILED:
        return None
    return Outcome.build_failure(FailureReason.UNKNOWN, detail=_UNREADABLE_DETAIL)
