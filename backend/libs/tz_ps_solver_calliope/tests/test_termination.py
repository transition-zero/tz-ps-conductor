from __future__ import annotations

import pytest
from tz_ps_models import FailureReason


@pytest.mark.parametrize(
    ("condition", "reason"),
    [
        ("optimal", None),
        ("infeasible", FailureReason.INFEASIBLE),
        ("primal infeasible or unbounded", FailureReason.INFEASIBLE),
        ("inf_or_unbd", FailureReason.INFEASIBLE),
        ("time limit reached", FailureReason.TIMED_OUT),
        ("maxTimeLimit", FailureReason.TIMED_OUT),
        ("time_limit", FailureReason.TIMED_OUT),
        ("other", FailureReason.SOLVER_ERROR),
        ("  Optimal ", None),
        ("optimal,optimal", None),
        ("optimal,infeasible", FailureReason.INFEASIBLE),
        ("time limit reached, optimal", FailureReason.TIMED_OUT),
    ],
)
def test_each_termination_condition_maps_to_one_failure_reason(
    condition: str, reason: FailureReason | None
) -> None:
    from tz_ps_solver_calliope.termination import map_termination_condition

    assert map_termination_condition(condition) is reason
