"""Every state change is one guarded UPDATE, never a read then a write: pysqlite emits
BEGIN before DML only, so a SELECT inside ``engine.begin()`` runs outside the
transaction and a read-modify-write here would be last-write-wins across processes.
"""

from __future__ import annotations

import json
import logging
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import ColumnElement, Connection, Row, ScalarSelect, Select, func, or_, select
from sqlalchemy.exc import IntegrityError
from tz_ps_models import (
    FailureReason,
    Job,
    JobStatus,
    NetworkRef,
    Outcome,
    RecordResult,
    Run,
    RunView,
    VersionId,
)
from tz_ps_models.run import require_a_pinned_version

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound._sqlite_engine import build_engine, migrate
from tz_ps_datawarehouse.adapters.outbound._sqlite_records import dump_model, load_model
from tz_ps_datawarehouse.adapters.outbound._sqlite_schema import JOBS, RUNS
from tz_ps_datawarehouse.errors import (
    EmptyIdempotencyKeyError,
    IdempotencyConflictError,
    RunNotFoundError,
    UnknownJobError,
)
from tz_ps_datawarehouse.run_store import DurableRunStore, RunRequest, RunSubmission

logger = logging.getLogger(__name__)

_LIVE_STATUSES = [status.value for status in JobStatus if not status.is_terminal]

_LATEST_JOB = JOBS.alias("latest_job")

# The stored value stays in the log, not on the wire, matching how an unmapped error is
# reported.
_UNREADABLE_DETAIL = "the stored outcome could not be read"


class SqliteRunStore(DurableRunStore):
    def __init__(self, url: str) -> None:
        self._engine = build_engine(url)
        migrate(self._engine)

    def submit(self, request: RunRequest, *, idempotency_key: str | None = None) -> RunSubmission:
        require_a_pinned_version(request.network)
        if idempotency_key == "":
            log_and_raise(logger, EmptyIdempotencyKeyError())
        if idempotency_key is None:
            return self._insert(request, None)
        replayed = self._replay(idempotency_key, request)
        return replayed if replayed is not None else self._claim(idempotency_key, request)

    def _claim(self, idempotency_key: str, request: RunRequest) -> RunSubmission:
        """Take the key, or yield to whoever took it between our read and our insert."""
        try:
            return self._insert(request, idempotency_key)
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
            if _request_of(row) != request:
                log_and_raise(logger, IdempotencyConflictError(idempotency_key))
            job_id = connection.execute(
                select(JOBS.c.job_id)
                .where(JOBS.c.run_id == row.run_id)
                .order_by(JOBS.c.sequence)
                .limit(1)
            ).scalar_one()
        return RunSubmission(run_id=row.run_id, job_id=job_id, is_new=False)

    def _insert(self, request: RunRequest, idempotency_key: str | None) -> RunSubmission:
        run_id = uuid.uuid4().hex
        job_id = uuid.uuid4().hex
        with self._engine.begin() as connection:
            _insert_run(connection, run_id, request, idempotency_key)
            _insert_job(connection, run_id, job_id)
        logger.info("submitted run %r as job %r", run_id, job_id)
        return RunSubmission(run_id=run_id, job_id=job_id, is_new=True)

    def get(self, run_id: str) -> Run:
        with self._engine.connect() as connection:
            run = self._require(connection, run_id)
        logger.debug("read run %r", run_id)
        return run

    def exists(self, run_id: str) -> bool:
        with self._engine.connect() as connection:
            row = connection.execute(
                select(RUNS.c.run_id).where(RUNS.c.run_id == run_id)
            ).one_or_none()
        return row is not None

    def create_job(self, run_id: str) -> str:
        job_id = uuid.uuid4().hex
        with self._engine.begin() as connection:
            _insert_job(connection, run_id, job_id)
        logger.info("created job %r for run %r", job_id, run_id)
        return job_id

    def get_job(self, job_id: str) -> Job:
        with self._engine.connect() as connection:
            job = self._require_job(connection, job_id)
        logger.debug("read job %r", job_id)
        return job

    def job_exists(self, job_id: str) -> bool:
        with self._engine.connect() as connection:
            row = connection.execute(
                select(JOBS.c.job_id).where(JOBS.c.job_id == job_id)
            ).one_or_none()
        return row is not None

    def latest_job(self, run_id: str) -> Job:
        statement = (
            select(JOBS).where(JOBS.c.run_id == run_id).order_by(JOBS.c.sequence.desc()).limit(1)
        )
        with self._engine.connect() as connection:
            row = connection.execute(statement).one_or_none()
        if row is None:
            log_and_raise(logger, RunNotFoundError(run_id))
        logger.debug("read the latest attempt at run %r", run_id)
        return _to_job(row)

    def mark_running(self, job_id: str) -> JobStatus:
        with self._engine.begin() as connection:
            if not _advance(connection, job_id, {"status": JobStatus.RUNNING.value}):
                # A late or redelivered 'started' must not resurrect a finished job.
                return self._require_job(connection, job_id).status
        logger.info("job %r is running", job_id)
        return JobStatus.RUNNING

    def record_outcome(
        self, job_id: str, outcome: Outcome, *, output_version_id: VersionId | None = None
    ) -> RecordResult:
        values = {"status": outcome.status.value, "outcome_json": dump_model(outcome)}
        with self._engine.begin() as connection:
            if not _advance(connection, job_id, values):
                return _refuse(self._require_job(connection, job_id), outcome)
            _close_the_run_of(
                connection,
                job_id,
                finished=outcome.is_success,
                output_version_id=output_version_id,
            )
        logger.info("job %r finished %s", job_id, outcome.status.value)
        return RecordResult.APPLIED

    def record_dispatch(self, job_id: str, workflow_id: str) -> RecordResult:
        with self._engine.begin() as connection:
            if not _claim_dispatch(connection, job_id, workflow_id):
                return _refuse_dispatch(self._require_job(connection, job_id))
        logger.info("job %r dispatched as workflow %r", job_id, workflow_id)
        return RecordResult.APPLIED

    def pending_dispatches(self) -> list[Job]:
        with self._engine.connect() as connection:
            rows = connection.execute(
                select(JOBS).where(JOBS.c.status.in_(_LIVE_STATUSES)).order_by(JOBS.c.sequence)
            )
            dispatches = [_to_job(row) for row in rows]
        logger.debug("listed pending dispatches: %d found", len(dispatches))
        return dispatches

    # Anything annotated `list[...]` must sit above `def list`, here and in every
    # implementer: after it, `list` in an annotation resolves to the method.
    def list_jobs(self, run_id: str | None = None) -> list[Job]:
        statement = select(JOBS).order_by(JOBS.c.sequence)
        if run_id is not None:
            statement = statement.where(JOBS.c.run_id == run_id)
        with self._engine.connect() as connection:
            jobs = [_to_job(row) for row in connection.execute(statement)]
        logger.debug("listed jobs: %d found", len(jobs))
        return jobs

    def list(self, network: NetworkRef | None = None) -> list[RunView]:
        statement = _runs_with_their_latest_job()
        if network is not None:
            statement = statement.where(*_columns_naming(network))
        with self._engine.connect() as connection:
            views = [_to_run_view(row) for row in connection.execute(statement)]
        logger.debug("listed runs: %d found", len(views))
        return views

    def _require(self, connection: Connection, run_id: str) -> Run:
        row = connection.execute(select(RUNS).where(RUNS.c.run_id == run_id)).one_or_none()
        if row is None:
            log_and_raise(logger, RunNotFoundError(run_id))
        return _to_run(row)

    def _require_job(self, connection: Connection, job_id: str) -> Job:
        row = connection.execute(select(JOBS).where(JOBS.c.job_id == job_id)).one_or_none()
        if row is None:
            log_and_raise(logger, UnknownJobError(job_id))
        return _to_job(row)


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _latest_job_id() -> ScalarSelect[Any]:
    """The id of the highest-sequence job of whichever RUNS row encloses this."""
    return (
        select(JOBS.c.job_id)
        .where(JOBS.c.run_id == RUNS.c.run_id)
        .order_by(JOBS.c.sequence.desc())
        .limit(1)
        .scalar_subquery()
    )


def _runs_with_their_latest_job() -> Select[Any]:
    """Only the job columns ``_to_job`` reads are selected: ``created_at`` and
    ``sequence`` are named by both tables, and a row cannot answer for two."""
    return (
        select(
            RUNS,
            _LATEST_JOB.c.job_id,
            _LATEST_JOB.c.status,
            _LATEST_JOB.c.outcome_json,
            _LATEST_JOB.c.workflow_id,
        )
        # The correlated subquery names JOBS as well, so the left side is stated rather
        # than inferred.
        .select_from(RUNS)
        .join(_LATEST_JOB, _LATEST_JOB.c.job_id == _latest_job_id())
        .order_by(RUNS.c.sequence.desc())
    )


def _columns_naming(network: NetworkRef) -> list[ColumnElement[bool]]:
    """A reference that pins no version filters on the network alone: a predicate for
    None renders as IS NULL, and every stored run pins a version."""
    named = _network_columns(network)
    return [RUNS.c[column] == value for column, value in named.items() if value is not None]


def _insert_run(
    connection: Connection,
    run_id: str,
    request: RunRequest,
    idempotency_key: str | None,
) -> None:
    connection.execute(
        RUNS.insert().values(
            run_id=run_id,
            **_network_columns(request.network),
            solve_params_json=json.dumps(dict(request.solve_params)),
            created_at=_now(),
            finished_at=None,
            idempotency_key=idempotency_key,
        )
    )


def _insert_job(connection: Connection, run_id: str, job_id: str) -> None:
    connection.execute(
        JOBS.insert().values(
            job_id=job_id,
            run_id=run_id,
            status=JobStatus.SUBMITTED.value,
            outcome_json=None,
            created_at=_now(),
            workflow_id=None,
        )
    )


def _close_the_run_of(
    connection: Connection,
    job_id: str,
    *,
    finished: bool,
    output_version_id: VersionId | None,
) -> None:
    """One statement, so the run is stamped in the same transaction as the outcome.

    Only a success stamps ``finished_at``, but either outcome names the version it
    authored, because a failed run writes one too to carry its status. An attempt that
    authored none writes NULL rather than skipping the column: leaving it would report
    a later attempt's results as the version an earlier, failed one wrote.
    """
    values: dict[str, Any] = {
        "output_version_id": None if output_version_id is None else str(output_version_id)
    }
    if finished:
        values["finished_at"] = _now()
    connection.execute(
        RUNS.update()
        .where(
            RUNS.c.run_id == select(JOBS.c.run_id).where(JOBS.c.job_id == job_id).scalar_subquery(),
            RUNS.c.finished_at.is_(None),
        )
        .values(**values)
    )


def _advance(connection: Connection, job_id: str, values: dict[str, str | None]) -> bool:
    """A terminal job is never overwritten, with one exception: a publish that could not
    store its results. That outcome is what the re-publish command exists to replace, and
    the run it belongs to never stamped ``finished_at``, so closing it still works."""
    return bool(
        connection.execute(
            JOBS.update()
            .where(
                JOBS.c.job_id == job_id,
                or_(JOBS.c.status.in_(_LIVE_STATUSES), _failed_to_store()),
            )
            .values(**values)
        ).rowcount
    )


def _failed_to_store() -> Any:
    """json_extract is SQLite's own; a Postgres store will spell this its own way, and
    a LIKE over the whole document would tie the guard to the field order."""
    return func.json_extract(JOBS.c.outcome_json, "$.failure_reason") == (
        FailureReason.STORAGE_ERROR.value
    )


def _claim_dispatch(connection: Connection, job_id: str, workflow_id: str) -> bool:
    return bool(
        connection.execute(
            JOBS.update()
            .where(JOBS.c.job_id == job_id, JOBS.c.workflow_id.is_(None))
            .values(workflow_id=workflow_id)
        ).rowcount
    )


def _refuse_dispatch(job: Job) -> RecordResult:
    logger.info("job %r is already dispatched as workflow %r", job.job_id, job.workflow_id)
    return RecordResult.DUPLICATE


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


def _network_columns(network: NetworkRef | None) -> dict[str, str | None]:
    if network is None:
        return {"network_project": None, "network_name": None, "network_version_id": None}
    return {
        "network_project": network.project,
        "network_name": network.name,
        "network_version_id": network.version_id,
    }


def _to_run(row: Row[Any]) -> Run:
    return Run(
        run_id=row.run_id,
        network=_network_of(row),
        solve_params=json.loads(row.solve_params_json),
        created_at=row.created_at,
        finished_at=row.finished_at,
        output_version_id=(
            VersionId(row.output_version_id) if row.output_version_id is not None else None
        ),
    )


def _to_run_view(row: Row[Any]) -> RunView:
    return RunView(run=_to_run(row), latest_attempt=_to_job(row))


def _request_of(row: Row[Any]) -> RunRequest:
    return RunRequest(network=_network_of(row), solve_params=json.loads(row.solve_params_json))


def _network_of(row: Row[Any]) -> NetworkRef | None:
    if row.network_project is None:
        return None
    return NetworkRef(
        project=row.network_project,
        name=row.network_name,
        version_id=VersionId(row.network_version_id),
    )


def _to_job(row: Row[Any]) -> Job:
    return Job(
        job_id=row.job_id,
        run_id=row.run_id,
        status=JobStatus(row.status),
        outcome=_outcome_of(row),
        workflow_id=row.workflow_id,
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
