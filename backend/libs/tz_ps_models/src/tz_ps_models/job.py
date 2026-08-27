"""Value types for the solve seam: the job record, its outcome, and the failure
vocabulary. These cross the wire, so they are Pydantic models."""

from __future__ import annotations

from enum import Enum
from typing import NewType

from pydantic import BaseModel, ConfigDict

from tz_ps_models.run import Run
from tz_ps_models.types import RunId

# Opaque correlation id linking a submission to its later completion.
JobId = NewType("JobId", str)


class FailureReason(Enum):
    """Why a job failed — a closed vocabulary; ``UNKNOWN`` requires a custom detail."""

    INFEASIBLE = "infeasible"
    TIMED_OUT = "timed_out"
    SOLVER_NOT_PROVISIONED = "solver_not_provisioned"
    TRANSPORT_NOT_CONFIGURED = "transport_not_configured"
    NO_SOLVER_FOUND = "no_solver_found"
    DISPATCH_ERROR = "dispatch_error"
    STORAGE_ERROR = "storage_error"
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
    """The disposition of a write a redelivery can repeat.

    CONFLICT is a genuine fault (two different terminal outcomes for one job); the
    store logs it and an out-of-process caller should alert on it and ack — never
    retry, since redelivery cannot reconcile a contradiction.
    """

    APPLIED = "applied"  # the outcome was written (job was non-terminal)
    DUPLICATE = "duplicate"  # same terminal status already recorded; first write stands
    CONFLICT = "conflict"  # a *different* terminal status was refused


class Outcome(BaseModel):
    """The terminal disposition of a job; build via :meth:`success` / :meth:`failure`."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    is_success: bool
    failure_reason: FailureReason | None = None
    detail: str | None = None

    @classmethod
    def success(cls) -> Outcome:
        # No results locator: the run id is the key, so a second identifier for
        # the same results would have nothing to say.
        return cls(is_success=True)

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
    """``run_id`` names the solve this job is one attempt at; a retry is a second job
    against the same run."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    job_id: JobId
    run_id: RunId
    status: JobStatus
    outcome: Outcome | None = None

    workflow_id: str | None = None
    """The workflow last dispatched for this job, and None until one is. An executor
    records it before it enqueues, so None means nothing ever accepted the job."""


class RunView(BaseModel):
    """A run with the attempt whose status is the run's, so a caller needing both does
    not follow the read with a lookup per run."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    run: Run
    latest_attempt: Job
