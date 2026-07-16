"""SolveFailure — the typed domain failure a Solver raises."""

from __future__ import annotations

from tz_ps_ports.types import FailureReason


class SolveFailure(Exception):
    """A domain solve failure (infeasible, timed-out, …) a Solver raises.

    Carries a ``FailureReason`` the runner maps straight onto the outcome.
    """

    def __init__(self, reason: FailureReason, detail: str | None = None) -> None:
        super().__init__(detail or reason.value)
        self.reason = reason
        self.detail = detail
