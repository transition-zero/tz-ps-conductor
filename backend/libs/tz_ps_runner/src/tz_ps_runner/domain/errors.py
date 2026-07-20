"""Errors raised across the solve seam. ``SolveFailure`` comes from tz_ps_ports."""

from __future__ import annotations

from tz_ps_ports import SolveFailure

from tz_ps_runner.domain.types import ResultRef

__all__ = [
    "SolveFailure",
    "ConflictingOutcomeError",
    "JobNotFinishedError",
    "UnknownJobError",
    "UnknownResultError",
    "UnknownSolverError",
]


class ConflictingOutcomeError(RuntimeError):
    """Raised when a job that already has a terminal outcome is handed a different one.

    A redelivery of the *same* terminal status is a harmless no-op; a conflicting
    one (e.g. SUCCEEDED then FAILED) signals a real delivery or solver fault that
    must not be silently swallowed.
    """

    def __init__(self, job_id: str, recorded: str, incoming: str) -> None:
        super().__init__(
            f"job {job_id!r} already recorded {recorded}; refusing conflicting {incoming}"
        )
        self.job_id = job_id
        self.recorded = recorded
        self.incoming = incoming


class JobNotFinishedError(ValueError):
    """Raised when results are read from a job that has no successful outcome."""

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
