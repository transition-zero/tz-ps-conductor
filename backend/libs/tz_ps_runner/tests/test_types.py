"""Phase 1: the value vocabulary of the solve seam.

Outcome is by-reference: on success it carries a ResultRef locator, never the
result payload itself (the bytes live behind the ResultStore). This is what lets
the store impl swap from in-memory to blob/parquet later without the seam
changing.
"""

from __future__ import annotations

import pytest
from tz_ps_runner import FailureReason, JobStatus, Outcome, ResultRef


def test_job_status_has_the_v1_states() -> None:
    assert {s.name for s in JobStatus} >= {
        "SUBMITTED",
        "RUNNING",
        "SUCCEEDED",
        "FAILED",
    }


def test_success_outcome_carries_a_reference_not_a_payload() -> None:
    ref = ResultRef(key="results/abc")
    outcome = Outcome.success(ref)

    assert outcome.is_success is True
    assert outcome.result_ref == ref
    assert outcome.failure_reason is None
    assert outcome.status is JobStatus.SUCCEEDED


def test_failure_outcome_carries_a_reason_and_no_reference() -> None:
    outcome = Outcome.failure(FailureReason.INFEASIBLE, detail="no feasible dispatch")

    assert outcome.is_success is False
    assert outcome.result_ref is None
    assert outcome.failure_reason is FailureReason.INFEASIBLE
    assert outcome.detail == "no feasible dispatch"
    assert outcome.status is JobStatus.FAILED


def test_a_known_reason_needs_no_detail() -> None:
    outcome = Outcome.failure(FailureReason.TIMED_OUT)

    assert outcome.failure_reason is FailureReason.TIMED_OUT
    assert outcome.detail is None


def test_unknown_reason_requires_a_custom_detail() -> None:
    # UNKNOWN has no category to lean on, so it must carry a message.
    with pytest.raises(ValueError, match="UNKNOWN requires"):
        Outcome.failure(FailureReason.UNKNOWN)

    outcome = Outcome.failure(FailureReason.UNKNOWN, detail="solver segfaulted")
    assert outcome.failure_reason is FailureReason.UNKNOWN
    assert outcome.detail == "solver segfaulted"


def test_result_ref_is_an_opaque_value() -> None:
    # Callers pass refs around by identity; they never parse them. Equal keys
    # compare equal and it is hashable (usable as a dict key in the store).
    assert ResultRef(key="k") == ResultRef(key="k")
    assert ResultRef(key="k") != ResultRef(key="other")
    assert hash(ResultRef(key="k")) == hash(ResultRef(key="k"))
