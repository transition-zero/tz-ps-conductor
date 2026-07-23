"""Exceptions the plug-in contracts raise: the solve failure channel and the
store lookup misses. ``FailureReason`` / ``ResultRef`` come from tz_ps_models."""

from __future__ import annotations

from tz_ps_models import FailureReason, ResultRef


class SolveFailure(Exception):
    """A domain solve failure (infeasible, timed-out, …) a Solver raises.

    Carries a ``FailureReason`` the runner maps straight onto the outcome.
    ``UNKNOWN`` carries no meaning of its own, so it requires a custom detail.
    """

    def __init__(self, reason: FailureReason, detail: str | None = None) -> None:
        if reason is FailureReason.UNKNOWN and not detail:
            raise ValueError("FailureReason.UNKNOWN requires a custom detail message")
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
