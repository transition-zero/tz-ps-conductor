"""What status a run's outcome gives the version it authors."""

from __future__ import annotations

import math

import pytest
from tz_ps_models import OBJECTIVE, FailureReason, NetworkModel, NetworkStatus, Outcome
from tz_ps_runner.fold import as_network_status, build_run_result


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


class TestARunResult:
    def test_an_objective_no_float_can_hold_is_a_float(self) -> None:
        network = NetworkModel(
            name="grid",
            framework_name="unregistered",
            metadata={OBJECTIVE: "NaN", "bound": math.inf, "flag": True, "note": "text"},
        )

        result = build_run_result(network)

        assert math.isnan(result.attribute(OBJECTIVE))
        assert result.attribute("bound") == math.inf
        assert [attribute.name for attribute in result.attributes] == ["bound", OBJECTIVE]
