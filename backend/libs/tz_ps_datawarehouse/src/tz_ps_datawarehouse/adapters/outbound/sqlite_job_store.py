"""The SQLite JobStore adapter, over a ``sqlite:///path`` URL that persists
across restarts.

The in-process lock makes the read-modify-write methods atomic for this process;
across processes they fall back to SQLite's own locking, which the busy timeout
absorbs.
"""

from __future__ import annotations

import logging
import threading
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, NamedTuple, TypeVar

from pydantic import BaseModel
from sqlalchemy import Engine, Row, create_engine, event, select
from sqlalchemy.exc import IntegrityError
from tz_ps_models import (
    Job,
    JobCreateResult,
    JobId,
    JobStatus,
    NetworkRef,
    Outcome,
    RecordResult,
)

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound._sqlite_schema import JOBS, METADATA
from tz_ps_datawarehouse.errors import (
    EmptyIdempotencyKeyError,
    IdempotencyConflictError,
    PathlessSqliteUrlError,
    UnknownJobError,
)
from tz_ps_datawarehouse.job_store import JobStore

logger = logging.getLogger(__name__)

_TERMINAL = frozenset({JobStatus.SUCCEEDED, JobStatus.FAILED})
_BUSY_TIMEOUT_MS = 5000

ModelType = TypeVar("ModelType", bound=BaseModel)


class PendingDispatch(NamedTuple):
    """A non-terminal job and the workflow last dispatched for it, if any."""

    job_id: JobId
    workflow_id: str | None


class SqliteJobStore(JobStore):
    def __init__(self, url: str) -> None:
        self._engine = _build_engine(url)
        METADATA.create_all(self._engine)
        self._lock = threading.Lock()

    def create(
        self, network: NetworkRef | None = None, *, idempotency_key: str | None = None
    ) -> JobCreateResult:
        if idempotency_key == "":
            log_and_raise(logger, EmptyIdempotencyKeyError())
        if idempotency_key is None:
            return JobCreateResult(job_id=self._insert(network, None), is_new=True)
        replayed = self._replay(idempotency_key, network)
        return replayed if replayed is not None else self._claim(idempotency_key, network)

    def _claim(self, idempotency_key: str, network: NetworkRef | None) -> JobCreateResult:
        """Take the key, or yield to whoever took it between our read and our insert."""
        try:
            return JobCreateResult(job_id=self._insert(network, idempotency_key), is_new=True)
        except IntegrityError:
            replayed = self._replay(idempotency_key, network)
            if replayed is None:
                raise
            return replayed

    def _replay(self, idempotency_key: str, network: NetworkRef | None) -> JobCreateResult | None:
        """The job already claiming this key, if any; refuses a different network."""
        with self._engine.connect() as connection:
            row = connection.execute(
                select(JOBS).where(JOBS.c.idempotency_key == idempotency_key)
            ).one_or_none()
        if row is None:
            return None
        if _to_job(row).network != network:
            log_and_raise(logger, IdempotencyConflictError(idempotency_key))
        return JobCreateResult(job_id=JobId(row.job_id), is_new=False)

    def _insert(self, network: NetworkRef | None, idempotency_key: str | None) -> JobId:
        job_id = JobId(uuid.uuid4().hex)
        with self._engine.begin() as connection:
            connection.execute(
                JOBS.insert().values(
                    job_id=job_id,
                    status=JobStatus.SUBMITTED.value,
                    outcome_json=None,
                    network_json=_dump(network),
                    created_at=datetime.now(UTC).isoformat(),
                    workflow_id=None,
                    idempotency_key=idempotency_key,
                )
            )
        logger.info("created job %r", job_id)
        return job_id

    def get(self, job_id: JobId) -> Job | None:
        with self._engine.connect() as connection:
            job = self._read(connection, job_id)
        logger.debug("read job %r", job_id)
        return job

    def list_jobs(self) -> list[Job]:
        with self._engine.connect() as connection:
            rows = connection.execute(select(JOBS).order_by(JOBS.c.created_at, JOBS.c.job_id))
            jobs = [_to_job(row) for row in rows]
        logger.debug("listed jobs: %d found", len(jobs))
        return jobs

    def mark_running(self, job_id: JobId) -> JobStatus:
        with self._lock, self._engine.begin() as connection:
            job = self._require(connection, job_id)
            if job.status in _TERMINAL:
                # A late or redelivered 'started' must not resurrect a finished job;
                # absorb it and report the terminal status, as FakeJobStore does.
                return job.status
            _update(connection, Job(job_id=job.job_id, status=JobStatus.RUNNING))
        logger.info("job %r is running", job_id)
        return JobStatus.RUNNING

    def record_outcome(self, job_id: JobId, outcome: Outcome) -> RecordResult:
        with self._lock, self._engine.begin() as connection:
            job = self._require(connection, job_id)
            if job.status in _TERMINAL:
                return _refuse(job, outcome)
            _update(connection, Job(job_id=job.job_id, status=outcome.status, outcome=outcome))
        logger.info("job %r finished %s", job_id, outcome.status.value)
        return RecordResult.APPLIED

    def record_dispatch(self, job_id: JobId, workflow_id: str) -> None:
        """Note the workflow now carrying this job.

        Written before the workflow is enqueued: a crash in between leaves an id
        whose workflow does not exist, which reconciliation can see and fail. The
        reverse order would leave a live workflow the store cannot find.
        """
        with self._engine.begin() as connection:
            connection.execute(
                JOBS.update().where(JOBS.c.job_id == job_id).values(workflow_id=workflow_id)
            )
        logger.info("job %r dispatched as workflow %r", job_id, workflow_id)

    def pending_dispatches(self) -> list[PendingDispatch]:
        """Every non-terminal job with its workflow, for start-up reconciliation."""
        terminal = [status.value for status in _TERMINAL]
        with self._engine.connect() as connection:
            rows = connection.execute(
                select(JOBS.c.job_id, JOBS.c.workflow_id)
                .where(JOBS.c.status.not_in(terminal))
                .order_by(JOBS.c.created_at, JOBS.c.job_id)
            )
            dispatches = [PendingDispatch(JobId(row.job_id), row.workflow_id) for row in rows]
        logger.debug("listed pending dispatches: %d found", len(dispatches))
        return dispatches

    def _require(self, connection: Any, job_id: JobId) -> Job:
        job = self._read(connection, job_id)
        if job is None:
            log_and_raise(logger, UnknownJobError(job_id))
        return job

    def _read(self, connection: Any, job_id: JobId) -> Job | None:
        row = connection.execute(select(JOBS).where(JOBS.c.job_id == job_id)).one_or_none()
        return None if row is None else _to_job(row)


def _refuse(job: Job, outcome: Outcome) -> RecordResult:
    if outcome.status is job.status:
        return RecordResult.DUPLICATE
    logger.error(
        "conflicting outcome for job %r: recorded %s, refused %s",
        job.job_id,
        job.status.value,
        outcome.status.value,
    )
    return RecordResult.CONFLICT


def _update(connection: Any, job: Job) -> None:
    connection.execute(
        JOBS.update()
        .where(JOBS.c.job_id == job.job_id)
        .values(status=job.status.value, outcome_json=_dump(job.outcome))
    )


def _dump(model: BaseModel | None) -> str | None:
    return None if model is None else model.model_dump_json()


def _to_job(row: Row[Any]) -> Job:
    return Job(
        job_id=JobId(row.job_id),
        status=JobStatus(row.status),
        outcome=_load(Outcome, row.outcome_json),
        network=_load(NetworkRef, row.network_json),
    )


def _load(model_type: type[ModelType], raw: str | None) -> ModelType | None:
    return None if raw is None else model_type.model_validate_json(raw)


def _build_engine(url: str) -> Engine:
    _path_of(url)
    engine = create_engine(url, connect_args={"check_same_thread": False})
    event.listen(engine, "connect", _apply_pragmas)
    return engine


def _path_of(url: str) -> Path:
    """Refuse a URL with no file path: SQLAlchemy treats it as a database private
    to one connection, so a second thread would silently see an empty database."""
    location = url.removeprefix("sqlite:///")
    if location == url or not location:
        log_and_raise(logger, PathlessSqliteUrlError(url))
    return Path(location)


def _apply_pragmas(connection: Any, _record: object) -> None:
    """WAL lets the solve thread write while a caller reads; the busy timeout
    absorbs the lock contention that follows."""
    cursor = connection.cursor()
    cursor.execute("PRAGMA journal_mode=WAL")
    cursor.execute(f"PRAGMA busy_timeout={_BUSY_TIMEOUT_MS}")
    cursor.close()
