"""Value types for the solve seam: the job record, its outcome, and the failure
vocabulary. These cross the wire, so they are Pydantic models."""

from __future__ import annotations

from enum import Enum
from typing import NewType

from pydantic import BaseModel, ConfigDict

from tz_ps_models.version import VersionId

# Opaque correlation id linking a submission to its later completion.
JobId = NewType("JobId", str)


class NetworkRef(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    project: str
    name: str
    version_id: VersionId | None = None


class FailureReason(Enum):
    """Why a job failed — a closed vocabulary; ``UNKNOWN`` requires a custom detail."""

    INFEASIBLE = "infeasible"
    TIMED_OUT = "timed_out"
    SOLVER_NOT_PROVISIONED = "solver_not_provisioned"
    TRANSPORT_NOT_CONFIGURED = "transport_not_configured"
    NO_SOLVER_FOUND = "no_solver_found"
    DISPATCH_ERROR = "dispatch_error"
    SOLVER_ERROR = "solver_error"
    RETRIES_EXHAUSTED = "retries_exhausted"
    UNKNOWN = "unknown"


class JobStatus(Enum):
    SUBMITTED = "submitted"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"

    @property
    def is_terminal(self) -> bool:
        return self in {JobStatus.SUCCEEDED, JobStatus.FAILED}


class RecordResult(Enum):
    """The disposition of a ``record_outcome`` call.

    CONFLICT is a genuine fault (two different terminal outcomes for one job); the
    store logs it and an out-of-process caller should alert on it and ack — never
    retry, since redelivery cannot reconcile a contradiction.
    """

    APPLIED = "applied"  # the outcome was written (job was non-terminal)
    DUPLICATE = "duplicate"  # same terminal status already recorded; first write stands
    CONFLICT = "conflict"  # a *different* terminal status was refused


class JobCreateResult(BaseModel):
    """The disposition of a ``create`` call.

    ``is_new`` is False only when an idempotency key replayed an existing job, and is
    what tells a caller not to dispatch the work a second time.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")

    job_id: JobId
    is_new: bool


class ResultRef(BaseModel):
    """An opaque results locator; v1 keys the in-memory store, later a blob/parquet object."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    key: str


class Outcome(BaseModel):
    """The terminal disposition of a job; build via :meth:`success` / :meth:`failure`."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    is_success: bool
    result_ref: ResultRef | None = None
    failure_reason: FailureReason | None = None
    detail: str | None = None

    @classmethod
    def success(cls, result_ref: ResultRef) -> Outcome:
        return cls(is_success=True, result_ref=result_ref)

    @classmethod
    def failure(cls, reason: FailureReason, detail: str | None = None) -> Outcome:
        """A failed outcome; ``detail`` is optional except for ``UNKNOWN``, which requires it."""
        if reason is FailureReason.UNKNOWN and not detail:
            raise ValueError("FailureReason.UNKNOWN requires a custom detail message")
        return cls(is_success=False, failure_reason=reason, detail=detail)

    @property
    def status(self) -> JobStatus:
        return JobStatus.SUCCEEDED if self.is_success else JobStatus.FAILED


class Job(BaseModel):
    """``network`` is None for a run from a model that was never saved."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    job_id: JobId
    status: JobStatus
    outcome: Outcome | None = None
    network: NetworkRef | None = None
