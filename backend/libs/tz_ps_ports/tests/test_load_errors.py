"""NetworkLoadError - the vocabulary a caller branches on when a file will not load.

Distinct from a translate failure, which happens after a successful read and
raises what it raised before this existed.
"""

from __future__ import annotations

import pytest
from tz_ps_ports import LoadFailureReason, NetworkLoadError, SolveFailure


def test_a_reason_without_a_detail_reads_as_the_reason() -> None:
    error = NetworkLoadError(LoadFailureReason.FILE_NOT_FOUND)

    assert error.reason is LoadFailureReason.FILE_NOT_FOUND
    assert error.detail is None
    assert str(error) == "file_not_found"


def test_a_detail_replaces_the_default_message() -> None:
    error = NetworkLoadError(LoadFailureReason.PYPSA_LOAD_FAILED, detail="not a pypsa network")

    assert error.reason is LoadFailureReason.PYPSA_LOAD_FAILED
    assert error.detail == "not a pypsa network"
    assert str(error) == "not a pypsa network"


def test_it_is_catchable_by_its_type_alone() -> None:
    # PyPSA does not reliably say why it refused a file, so a detail is a hint and
    # never something to branch on. Catching the type has to be enough on its own.
    with pytest.raises(NetworkLoadError) as caught:
        raise NetworkLoadError(LoadFailureReason.INVALID_NETCDF)

    assert caught.value.reason is LoadFailureReason.INVALID_NETCDF
    assert caught.value.detail is None


def test_the_guaranteed_reasons_are_the_five_a_caller_may_branch_on() -> None:
    # A caller matching these exhaustively must not meet a sixth without the
    # acceptance criteria changing first, so the set is pinned rather than sampled.
    assert {reason.value for reason in LoadFailureReason} == {
        "file_not_found",
        "permission_denied",
        "not_a_file",
        "invalid_netcdf",
        "pypsa_load_failed",
    }


def test_a_load_failure_is_not_a_solve_failure() -> None:
    # Raised at different stages and caught by different callers, so catching one
    # must not catch the other.
    assert not issubclass(NetworkLoadError, SolveFailure)
