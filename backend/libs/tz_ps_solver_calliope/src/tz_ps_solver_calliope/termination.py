from __future__ import annotations

from typing import Final

from tz_ps_models import FailureReason

# Spellings across Calliope's backends: HiGHS reports its model status lowercased,
# Pyomo and Gurobi report their own words for the same outcomes.
_REASONS: Final = {
    "infeasible": FailureReason.INFEASIBLE,
    "primal infeasible or unbounded": FailureReason.INFEASIBLE,
    "inf_or_unbd": FailureReason.INFEASIBLE,
    "time limit reached": FailureReason.TIMED_OUT,
    "maxtimelimit": FailureReason.TIMED_OUT,
    "time_limit": FailureReason.TIMED_OUT,
}

_OPTIMAL: Final = "optimal"


def map_termination_condition(condition: str) -> FailureReason | None:
    """None for an optimal solve. Any condition not named here is a solver error, and
    the caller puts the condition in the detail. Operate joins the conditions of its
    windows with commas, and is optimal only when each window is; otherwise the first
    condition that is not gives the reason."""
    for part in condition.split(","):
        spelt = part.strip().lower()
        if spelt != _OPTIMAL:
            return _REASONS.get(spelt, FailureReason.SOLVER_ERROR)
    return None
