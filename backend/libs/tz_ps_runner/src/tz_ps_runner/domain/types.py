"""Value types for the solve seam. ``JobId`` / ``FailureReason`` come from tz_ps_ports."""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum

# Re-exported so the runner-internal ``from ...domain.types import JobId`` keeps
# resolving; the canonical home is tz_ps_ports.
from tz_ps_ports import FailureReason, JobId

__all__ = ["JobId", "FailureReason", "JobStatus", "ResultRef", "Outcome", "Job"]


class JobStatus(Enum):
    """The lifecycle of a job. SUCCEEDED and FAILED are terminal."""

    SUBMITTED = "submitted"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"


@dataclass(frozen=True)
class ResultRef:
    """For v1 the job is in-memory; later it could reference a blob/parquer object."""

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
        """The terminal status this outcome maps to."""
        return JobStatus.SUCCEEDED if self.is_success else JobStatus.FAILED


@dataclass(frozen=True)
class Job:
    """The stored record of a run: its id, current status, and outcome once done."""

    job_id: JobId
    status: JobStatus
    outcome: Outcome | None = None
