"""Runs and jobs in the warehouse's PostgreSQL database, migrated by the same revisions."""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import Select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine
from tz_ps_models import (
    Job,
    JobStatus,
    Outcome,
    RecordResult,
    Run,
    RunMeasurements,
    RunView,
    VersionId,
)
from tz_ps_models.run import validate_a_pinned_version

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._postgresql_engine import (
    build_engine,
    start_migrated_engine,
)
from tz_ps_datawarehouse.adapters.outbound._postgresql_schema import JOBS, RUNS
from tz_ps_datawarehouse.adapters.outbound._run_records import (
    build_job,
    build_run,
    build_run_request,
    build_run_view,
    report_refused_dispatch,
    report_refused_outcome,
    serialize_model,
)
from tz_ps_datawarehouse.adapters.outbound._run_statements import (
    NewRun,
    RunClosing,
    RunStatements,
)
from tz_ps_datawarehouse.adapters.outbound.sync_wrappers import SyncDurableRunStore
from tz_ps_datawarehouse.errors import (
    EmptyIdempotencyKeyError,
    IdempotencyConflictError,
    RunNotFoundError,
    UnknownJobError,
)
from tz_ps_datawarehouse.run_store import (
    AsyncDurableRunStore,
    DurableRunStore,
    RunFilter,
    RunRequest,
    RunSubmission,
)

logger = logging.getLogger(__name__)


def _build_now() -> datetime:
    return datetime.now(UTC)


_STATEMENTS = RunStatements(RUNS, JOBS, _build_now)


def build_postgresql_run_store(url: str) -> DurableRunStore:
    """Every call runs on one event loop thread of its own, which ends with the process."""
    engine, loop_thread = start_migrated_engine(url)
    return SyncDurableRunStore(PostgresqlRunStore(engine), loop_thread)


def build_async_postgresql_run_store(url: str) -> AsyncDurableRunStore:
    """The connections open on the caller's event loop at the first call, so the
    migration runs on a loop of its own first."""
    start_migrated_engine(url).stop()
    return PostgresqlRunStore(build_engine(url))


class PostgresqlRunStore(AsyncDurableRunStore):
    def __init__(self, engine: AsyncEngine) -> None:
        self._engine = engine

    async def submit(
        self, request: RunRequest, *, idempotency_key: str | None = None
    ) -> RunSubmission:
        validate_a_pinned_version(request.network)
        if idempotency_key == "":
            raise_logged(logger, EmptyIdempotencyKeyError())
        if idempotency_key is None:
            return await self._create_run(NewRun(uuid.uuid4().hex, request, None))
        replayed = await self._replay(idempotency_key, request)
        if replayed is not None:
            return replayed
        return await self._claim(NewRun(uuid.uuid4().hex, request, idempotency_key))

    async def _claim(self, run: NewRun) -> RunSubmission:
        """Take the key, or yield to whoever took it between our read and our insert."""
        assert run.idempotency_key is not None
        try:
            return await self._create_run(run)
        except IntegrityError:
            replayed = await self._replay(run.idempotency_key, run.request)
            if replayed is None:
                raise
            return replayed

    async def _replay(self, idempotency_key: str, request: RunRequest) -> RunSubmission | None:
        async with self._engine.connect() as connection:
            claimed = await connection.execute(_STATEMENTS.build_claimed_run_query(idempotency_key))
            row = claimed.one_or_none()
            if row is None:
                return None
            if build_run_request(row) != request:
                raise_logged(logger, IdempotencyConflictError(idempotency_key))
            first_job = await connection.execute(_STATEMENTS.build_first_job_id_query(row.run_id))
            job_id: str = first_job.scalar_one()
        return RunSubmission(run_id=row.run_id, job_id=job_id, is_new=False)

    async def _create_run(self, run: NewRun) -> RunSubmission:
        job_id = uuid.uuid4().hex
        async with self._engine.begin() as connection:
            await connection.execute(_STATEMENTS.build_run_insert(run))
            await connection.execute(_STATEMENTS.build_job_insert(run.run_id, job_id))
        logger.info("submitted run %r as job %r", run.run_id, job_id)
        return RunSubmission(run_id=run.run_id, job_id=job_id, is_new=True)

    async def get(self, run_id: str) -> Run:
        async with self._engine.connect() as connection:
            row = (await connection.execute(_STATEMENTS.build_run_query(run_id))).one_or_none()
        if row is None:
            raise_logged(logger, RunNotFoundError(run_id))
        logger.debug("read run %r", run_id)
        return build_run(row)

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
        logger.info("job %r is running", job_id)
        return JobStatus.RUNNING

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
            "finished_at": _build_now(),
        }
        closing = RunClosing(outcome.is_success, output_version_id, measurements)
        close = _STATEMENTS.build_run_close(job_id, closing)
        async with self._engine.begin() as connection:
            if not await _advance(connection, job_id, values):
                return report_refused_outcome(await _get_job(connection, job_id), outcome)
            await connection.execute(close)
        logger.info("job %r finished %s", job_id, outcome.status.value)
        return RecordResult.APPLIED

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


async def _get_job(connection: AsyncConnection, job_id: str) -> Job:
    row = (await connection.execute(_STATEMENTS.build_job_query(job_id))).one_or_none()
    if row is None:
        raise_logged(logger, UnknownJobError(job_id))
    return build_job(row)


async def _advance(connection: AsyncConnection, job_id: str, values: dict[str, Any]) -> bool:
    advanced = await connection.execute(_STATEMENTS.build_job_advance(job_id, values))
    return bool(advanced.rowcount)
