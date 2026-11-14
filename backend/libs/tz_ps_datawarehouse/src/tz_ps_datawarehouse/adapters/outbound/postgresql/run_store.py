"""Runs and jobs in the warehouse's PostgreSQL database, migrated by the same revisions."""

from __future__ import annotations

import logging
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime
from itertools import batched
from typing import Any, override

from sqlalchemy import Row, Select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine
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
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import (
    LoopBoundEngine,
    build_engine,
    migrate_to_head,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import (
    JOBS,
    RUN_LOG_LINES,
    RUN_LOG_RESTARTS,
    RUNS,
)
from tz_ps_datawarehouse.adapters.outbound.sync_wrappers import SyncDurableRunStore
from tz_ps_datawarehouse.errors import (
    EmptyIdempotencyKeyError,
    IdempotencyConflictError,
    RunNotFoundError,
    UnknownJobError,
)
from tz_ps_datawarehouse.log_cap import LogCap
from tz_ps_datawarehouse.postgresql_limits import PostgresqlLimits
from tz_ps_datawarehouse.run_store import (
    AsyncDurableRunStore,
    DurableRunStore,
    RunFilter,
    RunRequest,
    RunSubmission,
)

logger = logging.getLogger(__name__)


def _serialize_time(at: datetime) -> datetime:
    return at


_STATEMENTS = RunStatements(RUNS, JOBS, _serialize_time)

_LOG_STATEMENTS = RunLogStatements(RunLogTables(RUN_LOG_LINES, RUN_LOG_RESTARTS), _serialize_time)

_DEFAULT_LOG_CAP = LogCap()

# asyncpg takes at most 32,767 parameters in one statement, and a line takes seven.
_LINES_PER_INSERT = 4_000


def build_postgresql_run_store(
    started: LoopBoundEngine, log_cap: LogCap = _DEFAULT_LOG_CAP
) -> DurableRunStore:
    """Every call runs on the engine's loop thread; whoever started the engine stops it."""
    store = PostgresqlRunStore(started.engine, log_cap)
    return SyncDurableRunStore(store, started.loop_thread)


def build_async_postgresql_run_store(
    url: str, limits: PostgresqlLimits, log_cap: LogCap = _DEFAULT_LOG_CAP
) -> AsyncDurableRunStore:
    migrate_to_head(url, limits)
    return PostgresqlRunStore(build_engine(url, limits), log_cap)


class PostgresqlRunStore(AsyncDurableRunStore):
    def __init__(self, engine: AsyncEngine, log_cap: LogCap = _DEFAULT_LOG_CAP) -> None:
        self._engine = engine
        self._log_cap = log_cap

    async def submit(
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
            return await self._create_run(new)
        replayed = await self._find_replayed_submission(idempotency_key, request)
        if replayed is not None:
            return replayed
        return await self._submit_keyed_run(new)

    async def _submit_keyed_run(self, run: NewRun) -> RunSubmission:
        """Take the key, or yield to whoever took it between our read and our insert."""
        assert run.idempotency_key is not None
        try:
            return await self._create_run(run)
        except IntegrityError:
            replayed = await self._find_replayed_submission(run.idempotency_key, run.request)
            if replayed is None:
                raise
            return replayed

    async def _find_replayed_submission(
        self, idempotency_key: str, request: RunRequest
    ) -> RunSubmission | None:
        async with self._engine.connect() as connection:
            claimed = await connection.execute(_STATEMENTS.build_claimed_run_query(idempotency_key))
            row = claimed.one_or_none()
            if row is None:
                return None
            if build_run_request(row) != request:
                raise_logged(logger, IdempotencyConflictError(idempotency_key))
            first_job = await connection.execute(_STATEMENTS.build_first_job_id_query(row.run_id))
            # one_or_none: a delete between the two reads leaves the key free, and a fresh
            # submission is the right answer.
            job_id: str | None = first_job.scalar_one_or_none()
            if job_id is None:
                return None
        with set_log_context(run=row.run_id, job=job_id):
            logger.info("run %r answered a replayed idempotency key", row.run_id)
        return RunSubmission(run_id=row.run_id, job_id=job_id, is_new=False)

    async def _create_run(self, run: NewRun) -> RunSubmission:
        job_id = uuid.uuid4().hex
        async with self._engine.begin() as connection:
            await connection.execute(_STATEMENTS.build_run_insert(run))
            await connection.execute(_STATEMENTS.build_job_insert(run.run_id, job_id))
        submission = RunSubmission(run_id=run.run_id, job_id=job_id, is_new=True)
        with set_log_context(run=run.run_id, job=job_id):
            log_the_submission(logger, submission, run.request.input)
        return submission

    async def get(self, run_id: str) -> Run:
        async with self._engine.connect() as connection:
            row = (await connection.execute(_STATEMENTS.build_run_query(run_id))).one_or_none()
        if row is None:
            raise_logged(logger, RunNotFoundError(run_id))
        logger.debug("read run %r", run_id)
        return build_run(row)

    async def find_run_by_idempotency_key(self, idempotency_key: str) -> Run | None:
        validate_storable_text(idempotency_key)
        async with self._engine.connect() as connection:
            claimed = await connection.execute(_STATEMENTS.build_claimed_run_query(idempotency_key))
            row = claimed.one_or_none()
        return None if row is None else build_run(row)

    async def get_view(self, run_id: str) -> RunView:
        async with self._engine.connect() as connection:
            statement = _STATEMENTS.build_run_view_query(run_id)
            row = (await connection.execute(statement)).one_or_none()
        if row is None:
            raise_logged(logger, RunNotFoundError(run_id))
        logger.debug("read run %r with its latest attempt", run_id)
        return build_run_view(row)

    @override
    async def exists(self, run_id: str) -> bool:
        async with self._engine.connect() as connection:
            found = await connection.execute(_STATEMENTS.build_run_id_query(run_id))
            return found.one_or_none() is not None

    async def create_job(self, run_id: str) -> str:
        job_id = uuid.uuid4().hex
        async with self._engine.begin() as connection:
            await connection.execute(_STATEMENTS.build_job_insert(run_id, job_id))
        logger.info("created job %r for run %r", job_id, run_id)
        return job_id

    async def get_job(self, job_id: str) -> Job:
        async with self._engine.connect() as connection:
            job = await _get_job(connection, job_id)
        logger.debug("read job %r", job_id)
        return job

    async def has_job(self, job_id: str) -> bool:
        async with self._engine.connect() as connection:
            found = await connection.execute(_STATEMENTS.build_job_id_query(job_id))
            return found.one_or_none() is not None

    async def get_latest_job(self, run_id: str) -> Job:
        async with self._engine.connect() as connection:
            latest = await connection.execute(_STATEMENTS.build_latest_job_query(run_id))
            row = latest.one_or_none()
        if row is None:
            raise_logged(logger, RunNotFoundError(run_id))
        logger.debug("read the latest attempt at run %r", run_id)
        return build_job(row)

    async def mark_running(self, job_id: str) -> JobStatus:
        async with self._engine.begin() as connection:
            if not (await connection.execute(_STATEMENTS.build_job_start(job_id))).rowcount:
                # A late or redelivered 'started' must not resurrect a finished job.
                return (await _get_job(connection, job_id)).status
        logger.debug("job %r is running", job_id)
        return JobStatus.RUNNING

    async def mark_publishing(self, job_id: str) -> JobStatus:
        async with self._engine.begin() as connection:
            if (await connection.execute(_STATEMENTS.build_publish_mark(job_id))).rowcount:
                logger.info("job %r is publishing its results", job_id)
            return (await _get_job(connection, job_id)).status

    async def mark_cancelled(self, job_id: str) -> JobStatus:
        closing = RunClosing(is_finished=False, output_version_id=None, measurements=None)
        async with self._engine.begin() as connection:
            if (await connection.execute(_STATEMENTS.build_job_cancel(job_id))).rowcount:
                await connection.execute(_STATEMENTS.build_run_close(job_id, closing))
                logger.info("job %r is cancelled", job_id)
            return (await _get_job(connection, job_id)).status

    async def record_outcome(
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
            "finished_at": datetime.now(UTC),
        }
        closing = RunClosing(outcome.is_success, output_version_id, measurements, outcome.warnings)
        close = _STATEMENTS.build_run_close(job_id, closing)
        async with self._engine.begin() as connection:
            if not await _update_live_job(connection, job_id, values):
                return report_refused_outcome(await _get_job(connection, job_id), outcome)
            await connection.execute(close)
        logger.info("job %r finished %s", job_id, outcome.status.value)
        return RecordResult.APPLIED

    async def append_log(self, job_id: str, attempt: int, lines: Sequence[LogLine]) -> None:
        async with self._engine.begin() as connection:
            locked = await _read_locked_job(connection, job_id)
            # The job row is locked, so no cancel or outcome lands between this check and
            # the insert, and a line that arrives after the job ended is not kept.
            written = lines if locked.status in LIVE_STATUSES else ()
            logged = LoggedAttempt(locked.run_id, job_id, attempt)
            if written:
                await _write_lines(connection, logged, written)
                await _discard_the_lines_past_the_cap(connection, logged, self._log_cap)
        logger.debug(
            "logged %d of %d lines for job %r attempt %d",
            len(written),
            len(lines),
            job_id,
            attempt,
        )

    async def restart_log(self, job_id: str, attempt: int) -> None:
        async with self._engine.begin() as connection:
            locked = await _read_locked_job(connection, job_id)
            logged = LoggedAttempt(locked.run_id, job_id, attempt)
            deleted = await connection.execute(_LOG_STATEMENTS.build_attempt_delete(logged))
            if deleted.rowcount:
                await connection.execute(_LOG_STATEMENTS.build_restart_marker_insert(logged))
                await _record_a_restart(connection, logged)
        logger.info(
            "restarted the log of job %r attempt %d: %d lines dropped",
            job_id,
            attempt,
            deleted.rowcount,
        )

    async def read_log(
        self,
        run_id: str,
        *,
        after: int | None = None,
        limit: int,
        attempt: JobAttempt | None = None,
    ) -> RunLog:
        async with self._engine.connect() as connection:
            # One snapshot for the lines and the restart count: a restart committed
            # between the two reads would tag the lines it dropped with its new count.
            await connection.execution_options(isolation_level="REPEATABLE READ")
            found = await connection.execute(_STATEMENTS.build_run_id_query(run_id))
            if found.one_or_none() is None:
                raise_logged(logger, RunNotFoundError(run_id))
            chosen = (
                attempt if attempt is not None else await _find_latest_attempt(connection, run_id)
            )
            if chosen is None:
                return RunLog(attempt=None, lines=[])
            window = _LOG_STATEMENTS.build_window_query(run_id, chosen, after, limit)
            rows = (await connection.execute(window)).all()
            restarts = await _read_restart_count(connection, chosen)
        lines = sorted((build_log_line(row) for row in rows), key=lambda line: line.seq)
        logger.debug("read %d log lines of run %r", len(lines), run_id)
        return RunLog(attempt=chosen._replace(restart=restarts), lines=lines)

    async def record_dispatch(self, job_id: str, workflow_id: str) -> RecordResult:
        claim = _STATEMENTS.build_dispatch_claim(job_id, workflow_id)
        async with self._engine.begin() as connection:
            if not (await connection.execute(claim)).rowcount:
                return report_refused_dispatch(await _get_job(connection, job_id))
        logger.info("job %r dispatched as workflow %r", job_id, workflow_id)
        return RecordResult.APPLIED

    async def list_pending_dispatches(self) -> list[Job]:
        dispatches = await self._list_jobs_of(_STATEMENTS.build_pending_dispatches_query())
        logger.debug("listed pending dispatches: %d found", len(dispatches))
        return dispatches

    # Anything annotated `list[...]` must sit above `def list`, here and in every
    # implementer: after it, `list` in an annotation resolves to the method.
    async def list_jobs(self, run_id: str | None = None) -> list[Job]:
        jobs = await self._list_jobs_of(_STATEMENTS.build_jobs_query(run_id))
        logger.debug("listed jobs: %d found", len(jobs))
        return jobs

    async def _list_jobs_of(self, statement: Select[Any]) -> list[Job]:
        async with self._engine.connect() as connection:
            return [build_job(row) for row in await connection.execute(statement)]

    async def list(
        self, filter: RunFilter | None = None, *, offset: int = 0, limit: int | None = None
    ) -> list[RunView]:
        statement = (
            _STATEMENTS.build_runs_with_their_latest_job_query(filter).offset(offset).limit(limit)
        )
        async with self._engine.connect() as connection:
            views = [build_run_view(row) for row in await connection.execute(statement)]
        logger.debug("listed runs: %d found", len(views))
        return views

    async def read_count(self, filter: RunFilter | None = None) -> int:
        async with self._engine.connect() as connection:
            counted = await connection.execute(_STATEMENTS.build_run_count_query(filter))
            return int(counted.scalar_one())

    async def delete(self, run_id: str) -> None:
        async with self._engine.begin() as connection:
            if (await connection.execute(_STATEMENTS.build_run_id_query(run_id))).one_or_none():
                # Locked, so an append_log that is writing a line finishes before the
                # lines go, and the next one finds no job.
                found = await connection.execute(
                    _STATEMENTS.build_job_ids_query(run_id).with_for_update()
                )
                job_ids = list(found.scalars())
                await connection.execute(_LOG_STATEMENTS.build_restarts_delete(job_ids))
                await connection.execute(_LOG_STATEMENTS.build_run_lines_delete(run_id))
                await connection.execute(_STATEMENTS.build_jobs_delete(run_id))
                await connection.execute(_STATEMENTS.build_run_delete(run_id))
            else:
                raise_logged(logger, RunNotFoundError(run_id))
        logger.info("deleted run %r", run_id)


async def _get_job(connection: AsyncConnection, job_id: str) -> Job:
    row = (await connection.execute(_STATEMENTS.build_job_query(job_id))).one_or_none()
    if row is None:
        raise_logged(logger, UnknownJobError(job_id))
    return build_job(row)


async def _update_live_job(
    connection: AsyncConnection, job_id: str, values: dict[str, Any]
) -> bool:
    advanced = await connection.execute(_STATEMENTS.build_job_advance(job_id, values))
    return bool(advanced.rowcount)


async def _read_locked_job(connection: AsyncConnection, job_id: str) -> Row[Any]:
    """Locks the job row, so two writes to one attempt's log run one after the other."""
    locked = await connection.execute(_STATEMENTS.build_job_query(job_id).with_for_update())
    row: Row[Any] | None = locked.one_or_none()
    if row is None:
        raise_logged(logger, UnknownJobError(job_id))
    return row


async def _record_a_restart(connection: AsyncConnection, logged: LoggedAttempt) -> None:
    """Call with the job row locked, so no other restart writes between the update and the
    insert."""
    counted = await connection.execute(_LOG_STATEMENTS.build_restart_count_update(logged))
    if not counted.rowcount:
        await connection.execute(_LOG_STATEMENTS.build_first_restart_insert(logged))


async def _read_restart_count(connection: AsyncConnection, attempt: JobAttempt) -> int:
    count = await connection.execute(_LOG_STATEMENTS.build_restart_count_query(attempt))
    return count.scalar() or 0


async def _find_latest_attempt(connection: AsyncConnection, run_id: str) -> JobAttempt | None:
    latest = await connection.execute(_LOG_STATEMENTS.build_latest_attempt_query(run_id))
    return build_job_attempt(latest.one_or_none())


async def _write_lines(
    connection: AsyncConnection, logged: LoggedAttempt, lines: Sequence[LogLine]
) -> None:
    for chunk in batched(lines, _LINES_PER_INSERT, strict=False):
        await connection.execute(_LOG_STATEMENTS.build_lines_insert(logged, chunk))


async def _discard_the_lines_past_the_cap(
    connection: AsyncConnection, logged: LoggedAttempt, cap: LogCap
) -> None:
    """A later drop takes the lines after the marker and adds to its count."""
    counted = await connection.execute(_LOG_STATEMENTS.build_kept_count_query(logged))
    excess = counted.scalar_one() - cap.head_lines - cap.tail_lines
    if excess <= 0:
        return
    dropped_lines = _LOG_STATEMENTS.build_dropped_lines(logged, cap.head_lines, excess)
    first = await connection.execute(_LOG_STATEMENTS.build_first_dropped_query(dropped_lines))
    first_dropped = first.scalar_one()
    await connection.execute(_LOG_STATEMENTS.build_dropped_delete(dropped_lines))
    found = await connection.execute(_LOG_STATEMENTS.build_drop_marker_query(logged))
    marker = found.one_or_none()
    if marker is None:
        insert = _LOG_STATEMENTS.build_drop_marker_insert(logged, first_dropped, excess)
        await connection.execute(insert)
        return
    update = _LOG_STATEMENTS.build_drop_marker_update(marker.seq, marker.dropped + excess)
    await connection.execute(update)
