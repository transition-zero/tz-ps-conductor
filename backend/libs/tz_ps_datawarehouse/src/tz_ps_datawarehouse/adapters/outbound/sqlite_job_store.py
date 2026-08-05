"""The SQLite JobStore adapter, over a ``sqlite:///path`` URL that persists
across restarts.

Every state change is one guarded UPDATE, never a read then a write: pysqlite emits
BEGIN before DML only, so a SELECT inside ``engine.begin()`` runs outside the
transaction and a read-modify-write here would be last-write-wins across processes.
"""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, TypeVar

from pydantic import BaseModel
from sqlalchemy import Connection, Engine, Row, create_engine, event, select
from sqlalchemy.engine import URL, make_url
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
    UnknownJobError,
)
from tz_ps_datawarehouse.job_store import DurableJobStore, PendingDispatch

logger = logging.getLogger(__name__)

_BUSY_TIMEOUT_MS = 5000
_LIVE_STATUSES = [status.value for status in JobStatus if not status.is_terminal]
_SQLITE = "sqlite"

ModelType = TypeVar("ModelType", bound=BaseModel)


class PathlessSqliteUrlError(ValueError):
    """Raised by SqliteJobStore when the url has no file path, e.g. ``sqlite://``.

    That URL is SQLAlchemy's spelling for a database private to one connection, so
    a second thread or a second connection sees an empty, table-less database.
    """

    def __init__(self, url: str) -> None:
        super().__init__(f"{url!r} has no file path; SqliteJobStore requires sqlite:///<path>")
        self.url = url


class NonSqliteUrlError(ValueError):
    def __init__(self, url: str, backend: str) -> None:
        super().__init__(f"{url!r} is a {backend} url; SqliteJobStore requires sqlite:///<path>")
        self.url = url


class SqliteJobStore(DurableJobStore):
    def __init__(self, url: str) -> None:
        self._engine = _build_engine(url)
        METADATA.create_all(self._engine)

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
            rows = connection.execute(select(JOBS).order_by(JOBS.c.sequence))
            jobs = [_to_job(row) for row in rows]
        logger.debug("listed jobs: %d found", len(jobs))
        return jobs

    def mark_running(self, job_id: JobId) -> JobStatus:
        with self._engine.begin() as connection:
            if not _advance(connection, job_id, {"status": JobStatus.RUNNING.value}):
                # A late or redelivered 'started' must not resurrect a finished job.
                return self._require(connection, job_id).status
        logger.info("job %r is running", job_id)
        return JobStatus.RUNNING

    def record_outcome(self, job_id: JobId, outcome: Outcome) -> RecordResult:
        values = {"status": outcome.status.value, "outcome_json": _dump(outcome)}
        with self._engine.begin() as connection:
            if not _advance(connection, job_id, values):
                return _refuse(self._require(connection, job_id), outcome)
        logger.info("job %r finished %s", job_id, outcome.status.value)
        return RecordResult.APPLIED

    def record_dispatch(self, job_id: JobId, workflow_id: str) -> None:
        with self._engine.begin() as connection:
            written = connection.execute(
                JOBS.update().where(JOBS.c.job_id == job_id).values(workflow_id=workflow_id)
            ).rowcount
        if not written:
            log_and_raise(logger, UnknownJobError(job_id))
        logger.info("job %r dispatched as workflow %r", job_id, workflow_id)

    def pending_dispatches(self) -> list[PendingDispatch]:
        """Every non-terminal job with its workflow, for start-up reconciliation."""
        with self._engine.connect() as connection:
            rows = connection.execute(
                select(JOBS.c.job_id, JOBS.c.workflow_id)
                .where(JOBS.c.status.in_(_LIVE_STATUSES))
                .order_by(JOBS.c.sequence)
            )
            dispatches = [PendingDispatch(JobId(row.job_id), row.workflow_id) for row in rows]
        logger.debug("listed pending dispatches: %d found", len(dispatches))
        return dispatches

    def _require(self, connection: Connection, job_id: JobId) -> Job:
        job = self._read(connection, job_id)
        if job is None:
            log_and_raise(logger, UnknownJobError(job_id))
        return job

    def _read(self, connection: Connection, job_id: JobId) -> Job | None:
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


def _advance(connection: Connection, job_id: JobId, values: dict[str, str | None]) -> bool:
    """Apply ``values`` only while the job is still live, and say whether it took."""
    return bool(
        connection.execute(
            JOBS.update()
            .where(JOBS.c.job_id == job_id, JOBS.c.status.in_(_LIVE_STATUSES))
            .values(**values)
        ).rowcount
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
    parsed = _parse_sqlite_url(url)
    # The engine opens the file but not the directories above it.
    Path(str(parsed.database)).parent.mkdir(parents=True, exist_ok=True)
    engine = create_engine(parsed, connect_args={"check_same_thread": False})
    event.listen(engine, "connect", _apply_pragmas)
    return engine


def _parse_sqlite_url(url: str) -> URL:
    """A pathless URL is SQLAlchemy's spelling for a database private to one
    connection, so a second thread would silently see an empty one."""
    parsed = make_url(url)
    if parsed.get_backend_name() != _SQLITE:
        log_and_raise(logger, NonSqliteUrlError(url, parsed.get_backend_name()))
    if not parsed.database:
        log_and_raise(logger, PathlessSqliteUrlError(url))
    return parsed


def _apply_pragmas(connection: Any, _record: object) -> None:
    """WAL lets the solve thread write while a caller reads; the busy timeout
    absorbs the lock contention that follows."""
    cursor = connection.cursor()
    cursor.execute("PRAGMA journal_mode=WAL")
    cursor.execute(f"PRAGMA busy_timeout={_BUSY_TIMEOUT_MS}")
    cursor.close()
