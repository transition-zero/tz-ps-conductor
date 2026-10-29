"""The models a run store builds from its rows, whichever database holds them."""

from __future__ import annotations

import json
import logging
from datetime import datetime
from typing import Any, TypeVar, cast

from pydantic import BaseModel, ValidationError
from sqlalchemy import Row
from tz_ps_models import (
    ExtendedFloat,
    FailureReason,
    Job,
    JobAttempt,
    JobStatus,
    LogSource,
    NetworkRef,
    Outcome,
    RecordResult,
    Run,
    RunLogLine,
    RunView,
    VersionId,
)
from tz_ps_models.values import normalise_extended_float

from tz_ps_datawarehouse.run_store import RunRequest, RunSubmission

logger = logging.getLogger(__name__)

ModelType = TypeVar("ModelType", bound=BaseModel)

# The stored value stays in the log, not on the wire, matching how an unmapped error is
# reported.
_UNREADABLE_DETAIL = "the stored outcome could not be read"

_MAX_LOGGED_PROBLEMS = 5
_MAX_LOGGED_PROBLEM_CHARACTERS = 300


def serialize_model(model: BaseModel | None) -> str | None:
    return None if model is None else model.model_dump_json()


def parse_model_or_none(
    model_type: type[ModelType], raw: str | None, record: str
) -> ModelType | None:
    """A record written by a newer vocabulary must not fail every other row in a listing,
    so an unreadable one is logged and reported as absent."""
    if raw is None:
        return None
    try:
        return model_type.model_validate_json(raw)
    except ValidationError as invalid:
        logger.error(
            "%s has an unreadable %s: %s",
            record,
            model_type.__name__,
            _build_problem_summary(invalid),
        )
        return None


def _build_problem_summary(invalid: ValidationError) -> str:
    # The stored text is not logged, and pydantic's own message quotes it.
    found = invalid.errors(include_input=False, include_url=False, include_context=False)
    problems = "; ".join(
        f"{'.'.join(map(str, problem['loc']))}: {problem['msg']}"
        for problem in found[:_MAX_LOGGED_PROBLEMS]
    )
    if len(problems) > _MAX_LOGGED_PROBLEM_CHARACTERS:
        problems = problems[:_MAX_LOGGED_PROBLEM_CHARACTERS] + "..."
    if len(found) > _MAX_LOGGED_PROBLEMS:
        problems += f"; and {len(found) - _MAX_LOGGED_PROBLEMS} more"
    return problems


def build_run(row: Row[Any]) -> Run:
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


def build_run_view(row: Row[Any]) -> RunView:
    attempt = _build_attempt(row, started_at=row.job_started_at, finished_at=row.job_finished_at)
    return RunView(run=build_run(row), latest_attempt=attempt)


def build_run_request(row: Row[Any]) -> RunRequest:
    return RunRequest(
        network=_build_network_ref(row), solve_params=json.loads(row.solve_params_json)
    )


def build_job(row: Row[Any]) -> Job:
    return _build_attempt(row, started_at=row.started_at, finished_at=row.finished_at)


def build_log_line(row: Row[Any]) -> RunLogLine:
    return RunLogLine(
        seq=row.seq, at=_parse_time(row.at), source=LogSource(row.source), text=row.text
    )


def build_job_attempt(row: Row[Any] | None) -> JobAttempt | None:
    return None if row is None else JobAttempt(job_id=row.job_id, attempt=row.attempt)


def log_the_submission(
    store_logger: logging.Logger, submission: RunSubmission, network: NetworkRef | None
) -> None:
    run_id, job_id = submission.run_id, submission.job_id
    if network is None:
        store_logger.info("submitted run %r as job %r for a network never saved", run_id, job_id)
        return
    store_logger.info(
        "submitted run %r as job %r for network %r (project %r) at version %s",
        run_id,
        job_id,
        network.name,
        network.project,
        network.version_id,
    )


def report_refused_dispatch(job: Job) -> RecordResult:
    if job.status is JobStatus.CANCELLED:
        logger.info("job %r was cancelled before its dispatch", job.job_id)
        return RecordResult.CANCELLED
    if job.workflow_id is None:
        logger.info("job %r ended before its dispatch", job.job_id)
    else:
        logger.info("job %r is already dispatched as workflow %r", job.job_id, job.workflow_id)
    return RecordResult.DUPLICATE


def report_refused_outcome(job: Job, outcome: Outcome) -> RecordResult:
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


def _parse_objective(stored: str | None) -> ExtendedFloat | None:
    """Stored as ``str`` of a float or a sentinel, both of which ``float`` reads back."""
    if stored is None:
        return None
    return cast(ExtendedFloat, normalise_extended_float(float(stored)))


def _build_attempt(
    row: Row[Any], *, started_at: datetime | str | None, finished_at: datetime | str | None
) -> Job:
    return Job(
        job_id=row.job_id,
        run_id=row.run_id,
        status=JobStatus(row.status),
        outcome=_build_outcome(row),
        started_at=_parse_timestamp(started_at),
        finished_at=_parse_timestamp(finished_at),
        workflow_id=row.workflow_id,
    )


def _parse_timestamp(stored: datetime | str | None) -> datetime | None:
    return None if stored is None else _parse_time(stored)


def _parse_time(stored: datetime | str) -> datetime:
    """SQLite stores a time as text, and PostgreSQL answers a ``datetime``."""
    return datetime.fromisoformat(stored) if isinstance(stored, str) else stored


def _build_network_ref(row: Row[Any]) -> NetworkRef | None:
    if row.network_project is None:
        return None
    return NetworkRef(
        project=row.network_project,
        name=row.network_name,
        version_id=VersionId(row.network_version_id),
    )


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
