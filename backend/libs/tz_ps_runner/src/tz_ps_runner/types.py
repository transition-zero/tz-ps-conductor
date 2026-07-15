"""Value types for the solve seam.

A solve is fire-and-forget. ``solve()`` returns a job id immediately; the result
arrives later and is addressed by that id. ``Outcome`` is the completion payload
delivered to the ``JobStore`` — it records the disposition and, on success, a
``ResultRef`` locator (never the payload; the bytes live behind the
``ResultStore``).
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum
from typing import NewType

# Opaque correlation id linking a submission to its later completion. It is just
# a string at the boundary so it can cross a queue / HTTP hop unchanged.
JobId = NewType("JobId", str)


class JobStatus(Enum):
    """The lifecycle of a job. SUCCEEDED and FAILED are terminal."""

    SUBMITTED = "submitted"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"


@dataclass(frozen=True)
class ResultRef:
    """An opaque locator for a solve's results.

    Callers pass it around by identity and never parse it. v1 keys an in-memory
    ResultStore; later the same ref could address a blob/parquet object.
    """

    key: str


@dataclass(frozen=True)
class Outcome:
    """The terminal disposition of a job.

    Constructed via :meth:`success` or :meth:`failure` rather than directly, so
    the success/reference and failure/reason invariants always hold.
    """

    is_success: bool
    result_ref: ResultRef | None = None
    failure_reason: str | None = None
    detail: str | None = None

    @classmethod
    def success(cls, result_ref: ResultRef) -> Outcome:
        return cls(is_success=True, result_ref=result_ref)

    @classmethod
    def failure(cls, reason: str, detail: str | None = None) -> Outcome:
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
