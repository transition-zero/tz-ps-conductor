"""Exceptions the plug-in contracts raise: the solve failure channel.
``FailureReason`` comes from tz_ps_models."""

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
