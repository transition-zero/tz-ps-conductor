"""The Outcome value type: success/failure construction and the UNKNOWN rule."""

from __future__ import annotations

import pytest
from pydantic import ValidationError
from tz_ps_runner import FailureReason, Outcome


def test_unknown_reason_requires_a_custom_detail() -> None:
    # UNKNOWN has no category to lean on, so it must carry a message.
    with pytest.raises(ValueError, match="UNKNOWN requires"):
        Outcome.build_failure(FailureReason.UNKNOWN)

    outcome = Outcome.build_failure(FailureReason.UNKNOWN, detail="solver segfaulted")
    assert outcome.failure_reason is FailureReason.UNKNOWN
    assert outcome.detail == "solver segfaulted"


@pytest.mark.parametrize("status", ["submitted", "running"])
def test_an_outcome_that_has_not_ended_is_refused(status: str) -> None:
    with pytest.raises(ValidationError):
        Outcome.model_validate({"status": status})


@pytest.mark.parametrize(
    "outcome",
    [
        Outcome.build_success(),
        Outcome.build_failure(FailureReason.INFEASIBLE),
        Outcome.build_cancelled(),
    ],
)
def test_an_outcome_round_trips_through_json(outcome: Outcome) -> None:
    assert Outcome.model_validate_json(outcome.model_dump_json()) == outcome
