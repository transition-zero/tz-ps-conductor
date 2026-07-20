"""Value types for the solve seam. ``JobId`` / ``FailureReason`` come from tz_ps_ports."""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum

# Re-exported for internal convenience; canonical home is tz_ps_ports.
from tz_ps_ports import FailureReason, JobId

__all__ = [
    "JobId",
    "FailureReason",
    "JobStatus",
    "RecordResult",
    "ResultRef",
    "Outcome",
    "Job",
]


class JobStatus(Enum):
    """The lifecycle of a job. SUCCEEDED and FAILED are terminal."""

    SUBMITTED = "submitted"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"


class RecordResult(Enum):
    """The disposition of a ``record_outcome`` call.

    CONFLICT is a genuine fault (two different terminal outcomes for one job); the
    store logs it and an out-of-process caller should alert on it and ack — never
    retry, since redelivery cannot reconcile a contradiction.
    """

    APPLIED = "applied"  # the outcome was written (job was non-terminal)
    DUPLICATE = "duplicate"  # same terminal status already recorded; first write stands
    CONFLICT = "conflict"  # a *different* terminal status was refused


@dataclass(frozen=True)
class ResultRef:
    """An opaque results locator; v1 keys the in-memory store, later a blob/parquet object."""

    key: str


@dataclass(frozen=True)
class Outcome:
    """The terminal disposition of a job; build via :meth:`success` / :meth:`failure`."""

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


@dataclass(frozen=True)
class Job:
    """The stored record of a run: its id, current status, and outcome once done."""

    job_id: JobId
    status: JobStatus
    outcome: Outcome | None = None
