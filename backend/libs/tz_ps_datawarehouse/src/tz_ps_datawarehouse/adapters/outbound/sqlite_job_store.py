"""Every state change is one guarded UPDATE, never a read then a write: pysqlite emits
BEGIN before DML only, so a SELECT inside ``engine.begin()`` runs outside the
transaction and a read-modify-write here would be last-write-wins across processes.
"""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import Connection, Row, select
from tz_ps_models import FailureReason, Job, JobId, JobStatus, Outcome, RecordResult, RunId

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound._sqlite_engine import build_engine, migrate
from tz_ps_datawarehouse.adapters.outbound._sqlite_records import dump_model, load_model
from tz_ps_datawarehouse.adapters.outbound._sqlite_schema import JOBS
from tz_ps_datawarehouse.errors import UnknownJobError
from tz_ps_datawarehouse.job_store import DurableJobStore, PendingDispatch

logger = logging.getLogger(__name__)

_LIVE_STATUSES = [status.value for status in JobStatus if not status.is_terminal]

# The stored value stays in the log, not on the wire, matching how an unmapped error is
# reported.
_UNREADABLE_DETAIL = "the stored outcome could not be read"


class SqliteJobStore(DurableJobStore):
    def __init__(self, url: str) -> None:
        self._engine = build_engine(url)
        migrate(self._engine)

    def create(self, run_id: RunId) -> JobId:
        job_id = JobId(uuid.uuid4().hex)
        with self._engine.begin() as connection:
            connection.execute(
                JOBS.insert().values(
                    job_id=job_id,
                    run_id=run_id,
                    status=JobStatus.SUBMITTED.value,
                    outcome_json=None,
                    created_at=datetime.now(UTC).isoformat(),
                    workflow_id=None,
                )
            )
        logger.info("created job %r for run %r", job_id, run_id)
        return job_id

    def get(self, job_id: JobId) -> Job:
        with self._engine.connect() as connection:
            job = self._require(connection, job_id)
        logger.debug("read job %r", job_id)
        return job

    def exists(self, job_id: JobId) -> bool:
        with self._engine.connect() as connection:
            row = connection.execute(
                select(JOBS.c.job_id).where(JOBS.c.job_id == job_id)
            ).one_or_none()
        return row is not None

    def mark_running(self, job_id: JobId) -> JobStatus:
        with self._engine.begin() as connection:
            if not _advance(connection, job_id, {"status": JobStatus.RUNNING.value}):
                # A late or redelivered 'started' must not resurrect a finished job.
                return self._require(connection, job_id).status
        logger.info("job %r is running", job_id)
        return JobStatus.RUNNING

    def record_outcome(self, job_id: JobId, outcome: Outcome) -> RecordResult:
        values = {"status": outcome.status.value, "outcome_json": dump_model(outcome)}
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
        with self._engine.connect() as connection:
            rows = connection.execute(
                select(JOBS.c.job_id, JOBS.c.workflow_id)
                .where(JOBS.c.status.in_(_LIVE_STATUSES))
                .order_by(JOBS.c.sequence)
            )
            dispatches = [PendingDispatch(JobId(row.job_id), row.workflow_id) for row in rows]
        logger.debug("listed pending dispatches: %d found", len(dispatches))
        return dispatches

    # Anything annotated `list[...]` must sit above `def list`, here and in every
    # implementer: after it, `list` in an annotation resolves to the method.
    def list(self, run_id: RunId | None = None) -> list[Job]:
        statement = select(JOBS).order_by(JOBS.c.sequence)
        if run_id is not None:
            statement = statement.where(JOBS.c.run_id == run_id)
        with self._engine.connect() as connection:
            jobs = [_to_job(row) for row in connection.execute(statement)]
        logger.debug("listed jobs: %d found", len(jobs))
        return jobs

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
    return bool(
        connection.execute(
            JOBS.update()
            .where(JOBS.c.job_id == job_id, JOBS.c.status.in_(_LIVE_STATUSES))
            .values(**values)
        ).rowcount
    )


def _to_job(row: Row[Any]) -> Job:
    return Job(
        job_id=JobId(row.job_id),
        run_id=RunId(row.run_id),
        status=JobStatus(row.status),
        outcome=_outcome_of(row),
    )


def _outcome_of(row: Row[Any]) -> Outcome | None:
    if row.outcome_json is None:
        return None
    outcome = load_model(Outcome, row.outcome_json, f"job {row.job_id!r}")
    return outcome if outcome is not None else _stand_in_for(JobStatus(row.status))


def _stand_in_for(status: JobStatus) -> Outcome | None:
    """The status column is authoritative: a failed job still reports a failure, while a
    succeeded one has lost the reference to its results and can report none."""
    if status is not JobStatus.FAILED:
        return None
    return Outcome.failure(FailureReason.UNKNOWN, detail=_UNREADABLE_DETAIL)
