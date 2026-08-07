"""SolveFailure — the failure vocabulary a third-party solver codes against."""

from __future__ import annotations

import pickle

import pytest
from tz_ps_models import FailureReason
from tz_ps_ports import SolveFailure, TransientSolveError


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


def test_transient_solve_error_carries_its_detail() -> None:
    error = TransientSolveError("licence server refused the connection")

    assert error.detail == "licence server refused the connection"
    assert str(error) == "licence server refused the connection"


def test_transient_solve_error_survives_a_pickle_round_trip() -> None:
    # DBOS serializes a failed step's exception and rebuilds it on replay, so a
    # constructor that stops matching `args` would break the durable retry count.
    restored = pickle.loads(pickle.dumps(TransientSolveError("gone")))

    assert isinstance(restored, TransientSolveError)
    assert restored.detail == "gone"


def test_a_transient_failure_is_not_a_solve_failure() -> None:
    # A caller retries on one and records the other, so catching SolveFailure must
    # not catch this.
    assert not issubclass(TransientSolveError, SolveFailure)


def test_retries_exhausted_is_a_failure_reason() -> None:
    assert FailureReason.RETRIES_EXHAUSTED.value == "retries_exhausted"
