"""Errors raised across the solve seam. ``SolveFailure`` comes from tz_ps_ports."""

from __future__ import annotations

# Re-exported so runner-internal imports keep resolving; canonical home is tz_ps_ports.
from tz_ps_ports import SolveFailure

from tz_ps_runner.domain.types import ResultRef

__all__ = [
    "SolveFailure",
    "JobNotFinishedError",
    "UnknownJobError",
    "UnknownResultError",
    "UnknownSolverError",
]


class JobNotFinishedError(ValueError):
    """Raised when results are read from a job that has no successful outcome.

    A ValueError, not a KeyError like the Unknown* errors: nothing is missing from
    a store — the job is simply still running, or finished by failing. That is an
    ordinary state in a fire-and-forget API, so callers get a type they can catch
    without swallowing every other ValueError.
    """

    def __init__(self, job_id: str, status: str) -> None:
        super().__init__(f"job {job_id!r} has no results (status {status})")
        self.job_id = job_id
        self.status = status


class UnknownJobError(KeyError):
    """Raised when a job id is not present in the store."""

    def __init__(self, job_id: str) -> None:
        super().__init__(f"no job with id {job_id!r}")
        self.job_id = job_id


class UnknownResultError(KeyError):
    """Raised when a ResultRef does not resolve to stored results."""

    def __init__(self, ref: ResultRef) -> None:
        super().__init__(f"no results stored for ref {ref.key!r}")
        self.ref = ref


class UnknownSolverError(KeyError):
    """Raised when no solver is registered for a framework."""

    def __init__(self, framework_name: str, available: list[str]) -> None:
        super().__init__(
            f"no solver registered for framework {framework_name!r}. "
            f"Registered: {sorted(available)}"
        )
        self.framework_name = framework_name
        self.available = available
