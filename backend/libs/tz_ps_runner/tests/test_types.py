"""The Outcome value type: success/failure construction and the UNKNOWN rule."""

from __future__ import annotations

import pytest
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
