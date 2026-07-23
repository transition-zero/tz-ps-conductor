"""SolveFailure — the failure vocabulary a third-party solver codes against."""

from __future__ import annotations

import pytest
from tz_ps_models import FailureReason
from tz_ps_ports import SolveFailure


def test_reason_without_a_detail_reads_as_the_reason() -> None:
    failure = SolveFailure(FailureReason.INFEASIBLE)

    assert failure.reason is FailureReason.INFEASIBLE
    assert failure.detail is None
    assert str(failure) == "infeasible"


def test_a_detail_replaces_the_default_message() -> None:
    failure = SolveFailure(FailureReason.TIMED_OUT, detail="gave up after 30s")

    assert failure.reason is FailureReason.TIMED_OUT
    assert failure.detail == "gave up after 30s"
    assert str(failure) == "gave up after 30s"


def test_unknown_carries_its_detail() -> None:
    failure = SolveFailure(FailureReason.UNKNOWN, detail="segfault in the LP writer")

    assert failure.reason is FailureReason.UNKNOWN
    assert str(failure) == "segfault in the LP writer"


@pytest.mark.parametrize("detail", [None, ""])
def test_unknown_without_a_detail_is_rejected_at_construction(detail: str | None) -> None:
    # UNKNOWN says nothing on its own, so the detail is the whole message. Enforced
    # here rather than in the runner: this is the package solver authors code against,
    # and a failure raised without one would otherwise strand the job downstream.
    with pytest.raises(ValueError, match="requires a custom detail"):
        SolveFailure(FailureReason.UNKNOWN, detail=detail)


def test_solve_failure_is_catchable_as_an_exception() -> None:
    with pytest.raises(SolveFailure) as caught:
        raise SolveFailure(FailureReason.SOLVER_NOT_PROVISIONED)

    assert caught.value.reason is FailureReason.SOLVER_NOT_PROVISIONED
