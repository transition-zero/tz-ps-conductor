"""The Outcome value type: success/failure construction and the UNKNOWN rule."""

from __future__ import annotations

import pytest
from pydantic import ValidationError
from tz_ps_runner import FailureReason, JobStatus, Outcome


def test_a_success_carries_no_reason() -> None:
    """It names no results either: the run id is the key, so a second identifier
    for the same results would have nothing to say."""
    outcome = Outcome.build_success()

    assert outcome.is_success is True
    assert outcome.failure_reason is None
    assert outcome.status is JobStatus.SUCCEEDED


def test_failure_outcome_carries_a_reason() -> None:
    outcome = Outcome.build_failure(FailureReason.INFEASIBLE, detail="no feasible dispatch")

    assert outcome.is_success is False
    assert outcome.failure_reason is FailureReason.INFEASIBLE
    assert outcome.detail == "no feasible dispatch"
    assert outcome.status is JobStatus.FAILED


def test_a_known_reason_needs_no_detail() -> None:
    outcome = Outcome.build_failure(FailureReason.TIMED_OUT)

    assert outcome.failure_reason is FailureReason.TIMED_OUT
    assert outcome.detail is None


def test_unknown_reason_requires_a_custom_detail() -> None:
    # UNKNOWN has no category to lean on, so it must carry a message.
    with pytest.raises(ValueError, match="UNKNOWN requires"):
        Outcome.build_failure(FailureReason.UNKNOWN)

    outcome = Outcome.build_failure(FailureReason.UNKNOWN, detail="solver segfaulted")
    assert outcome.failure_reason is FailureReason.UNKNOWN
    assert outcome.detail == "solver segfaulted"


def test_a_cancel_neither_succeeds_nor_fails() -> None:
    outcome = Outcome.build_cancelled()

    assert (outcome.status, outcome.is_success, outcome.is_failure, outcome.failure_reason) == (
        JobStatus.CANCELLED,
        False,
        False,
        None,
    )


@pytest.mark.parametrize("status", ["submitted", "running"])
def test_an_outcome_that_has_not_ended_is_refused(status: str) -> None:
    with pytest.raises(ValidationError):
        Outcome.model_validate({"status": status})


@pytest.mark.parametrize(
    ("stored", "status"),
    [
        ('{"is_success": true}', JobStatus.SUCCEEDED),
        ('{"is_success": false, "failure_reason": "infeasible"}', JobStatus.FAILED),
    ],
)
def test_an_outcome_stored_as_a_success_flag_reads_as_its_status(
    stored: str, status: JobStatus
) -> None:
    assert Outcome.model_validate_json(stored).status is status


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
