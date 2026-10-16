"""Value types for the solve seam: the job record, its outcome, and the failure
vocabulary. These cross the wire, so they are Pydantic models."""

from __future__ import annotations

from datetime import datetime
from enum import Enum
from typing import Annotated, Any, Literal

from pydantic import BaseModel, BeforeValidator, ConfigDict, model_validator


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
    OUT_OF_MEMORY = "out_of_memory"
    UNKNOWN = "unknown"
    INVALID = "invalid"
    """The network cannot be solved as it stands, such as a custom constraint holding no
    decision variable."""


class JobStatus(Enum):
    SUBMITTED = "submitted"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELLED = "cancelled"

    @property
    def is_terminal(self) -> bool:
        return self in {JobStatus.SUCCEEDED, JobStatus.FAILED, JobStatus.CANCELLED}


class RecordResult(Enum):
    """The disposition of a write a redelivery can repeat.

    CONFLICT is a genuine fault (two different terminal outcomes for one job); the
    store logs it and an out-of-process caller should alert on it and ack — never
    retry, since redelivery cannot reconcile a contradiction.
    """

    APPLIED = "applied"  # the outcome was written (job was non-terminal)
    DUPLICATE = "duplicate"  # same terminal status already recorded; first write stands
    CONFLICT = "conflict"  # a *different* terminal status was refused
    CANCELLED = "cancelled"  # the job was cancelled first; the cancel stands, and no fault
    TOO_LATE = "too_late"  # a cancel found the job finished or publishing its results


class Outcome(BaseModel):
    """The terminal disposition of a job; build via :meth:`build_success`,
    :meth:`build_failure` or :meth:`build_cancelled`."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    status: Annotated[
        Literal[JobStatus.SUCCEEDED, JobStatus.FAILED, JobStatus.CANCELLED],
        BeforeValidator(lambda stored: JobStatus(stored)),
    ]
    failure_reason: FailureReason | None = None
    detail: str | None = None

    @model_validator(mode="before")
    @classmethod
    def _read_a_stored_success_flag(cls, stored: Any) -> Any:
        """Stored outcomes and workflow checkpoints may still carry ``is_success``."""
        if isinstance(stored, dict) and "is_success" in stored:
            stored = dict(stored)
            is_success = stored.pop("is_success")
            stored["status"] = JobStatus.SUCCEEDED if is_success else JobStatus.FAILED
        return stored

    @classmethod
    def build_success(cls) -> Outcome:
        return cls(status=JobStatus.SUCCEEDED)

    @classmethod
    def build_failure(cls, reason: FailureReason, detail: str | None = None) -> Outcome:
        """A failed outcome; ``detail`` is optional except for ``UNKNOWN``, which requires it."""
        if reason is FailureReason.UNKNOWN and not detail:
            raise ValueError("FailureReason.UNKNOWN requires a custom detail message")
        return cls(status=JobStatus.FAILED, failure_reason=reason, detail=detail)

    @classmethod
    def build_cancelled(cls) -> Outcome:
        return cls(status=JobStatus.CANCELLED)

    @property
    def is_success(self) -> bool:
        return self.status is JobStatus.SUCCEEDED

    @property
    def is_failure(self) -> bool:
        return self.status is JobStatus.FAILED


class Job(BaseModel):
    """``run_id`` names the solve this job is one attempt at; a retry is a second job
    against the same run."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    job_id: str
    run_id: str
    status: JobStatus
    outcome: Outcome | None = None
    started_at: datetime | None = None
    finished_at: datetime | None = None
    """When the job reached a terminal outcome, whichever it was."""

    workflow_id: str | None = None
    """The workflow last dispatched for this job, and None until one is. An executor
    records it before it enqueues, so None means nothing ever accepted the job."""
