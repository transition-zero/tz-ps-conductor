"""Errors raised across the solve seam."""

from __future__ import annotations

from tz_ps_runner.domain.types import FailureReason, ResultRef


class SolveFailure(Exception):
    """A domain solve failure (infeasible, timed-out, …) a Solver raises.

    Carries a ``FailureReason`` the executor maps straight onto the ``Outcome``.
    """

    def __init__(self, reason: FailureReason, detail: str | None = None) -> None:
        super().__init__(detail or reason.value)
        self.reason = reason
        self.detail = detail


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
