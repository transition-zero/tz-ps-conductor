"""What status a run's outcome gives the version it authors."""

from __future__ import annotations

import pytest
from tz_ps_models import FailureReason, NetworkStatus, Outcome
from tz_ps_runner.fold import as_network_status


class TestStatusOf:
    def test_a_success_is_succeeded(self) -> None:
        assert as_network_status(Outcome.build_success()) is NetworkStatus.SUCCEEDED

    def test_a_model_the_solver_refused_is_infeasible(self) -> None:
        outcome = Outcome.build_failure(FailureReason.INFEASIBLE)

        assert as_network_status(outcome) is NetworkStatus.INFEASIBLE

    def test_a_network_the_solver_cannot_solve_as_it_stands_is_invalid(self) -> None:
        outcome = Outcome.build_failure(FailureReason.INVALID)

        assert as_network_status(outcome) is NetworkStatus.INVALID

    @pytest.mark.parametrize(
        "reason",
        [
            reason
            for reason in FailureReason
            if reason not in (FailureReason.INFEASIBLE, FailureReason.INVALID)
        ],
    )
    def test_every_other_failure_is_failed(self, reason: FailureReason) -> None:
        # UNKNOWN is the one reason that insists on a detail.
        outcome = Outcome.build_failure(
            reason, detail="why" if reason is FailureReason.UNKNOWN else None
        )
        assert as_network_status(outcome) is NetworkStatus.FAILED
