"""Every state change is one guarded UPDATE, never a read then a write: pysqlite emits
BEGIN before DML only, so a SELECT inside ``engine.begin()`` runs outside the
transaction and a read-modify-write here would be last-write-wins across processes.
"""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import Connection
from sqlalchemy.exc import IntegrityError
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
from tz_ps_datawarehouse.adapters.outbound._sqlite_engine import build_engine, migrate
from tz_ps_datawarehouse.adapters.outbound._sqlite_schema import JOBS, RUNS
from tz_ps_datawarehouse.errors import (
    EmptyIdempotencyKeyError,
    IdempotencyConflictError,
    RunNotFoundError,
    UnknownJobError,
)
from tz_ps_datawarehouse.run_store import DurableRunStore, RunFilter, RunRequest, RunSubmission

logger = logging.getLogger(__name__)


def _build_now_timestamp() -> str:
    return datetime.now(UTC).isoformat()


_STATEMENTS = RunStatements(RUNS, JOBS, _build_now_timestamp)


class SqliteRunStore(DurableRunStore):
    def __init__(self, url: str) -> None:
        self._engine = build_engine(url)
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
                _STATEMENTS.build_claimed_run_query(idempotency_key)
            ).one_or_none()
            if row is None:
                return None
            if build_run_request(row) != request:
                raise_logged(logger, IdempotencyConflictError(idempotency_key))
            job_id: str = connection.execute(
                _STATEMENTS.build_first_job_id_query(row.run_id)
            ).scalar_one()
        return RunSubmission(run_id=row.run_id, job_id=job_id, is_new=False)

    def _create_run(self, request: RunRequest, idempotency_key: str | None) -> RunSubmission:
        run_id = uuid.uuid4().hex
        job_id = uuid.uuid4().hex
        with self._engine.begin() as connection:
            _create_run_row(connection, NewRun(run_id, request, idempotency_key))
            _create_job_row(connection, run_id, job_id)
        logger.info("submitted run %r as job %r", run_id, job_id)
        return RunSubmission(run_id=run_id, job_id=job_id, is_new=True)

    def get(self, run_id: str) -> Run:
        with self._engine.connect() as connection:
            run = self._get_run(connection, run_id)
        logger.debug("read run %r", run_id)
        return run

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
        logger.info("job %r is running", job_id)
        return JobStatus.RUNNING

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
                return report_refused_outcome(self._get_job(connection, job_id), outcome)
            closing = RunClosing(outcome.is_success, output_version_id, measurements)
            connection.execute(_STATEMENTS.build_run_close(job_id, closing))
        logger.info("job %r finished %s", job_id, outcome.status.value)
        return RecordResult.APPLIED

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


def _create_run_row(connection: Connection, run: NewRun) -> None:
    connection.execute(_STATEMENTS.build_run_insert(run))


def _create_job_row(connection: Connection, run_id: str, job_id: str) -> None:
    connection.execute(_STATEMENTS.build_job_insert(run_id, job_id))


def _advance(connection: Connection, job_id: str, values: dict[str, Any]) -> bool:
    return bool(connection.execute(_STATEMENTS.build_job_advance(job_id, values)).rowcount)
