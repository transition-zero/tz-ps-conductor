from __future__ import annotations

from tz_ps_models import FailureReason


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


class TransientSolveError(Exception):
    """An environmental solve failure a Solver raises when a retry may succeed.

    Keep the single ``detail`` argument: DBOS rebuilds a failed step's exception from
    ``args`` on replay, and a constructor that stops matching would lose the retry count.
    """

    def __init__(self, detail: str) -> None:
        super().__init__(detail)
        self.detail = detail
