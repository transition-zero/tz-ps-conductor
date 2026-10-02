from __future__ import annotations

import copy
import pickle

import pytest
from tz_ps_models import InvalidNetworkValuesError
from tz_ps_models.component import ComponentKey
from tz_ps_models.errors import Inconsistency


def _build_inconsistency(name: str) -> Inconsistency:
    return Inconsistency(ComponentKey(name, "Generator"), "bus", f"{name} names no bus")


def _build_error() -> InvalidNetworkValuesError:
    return InvalidNetworkValuesError([_build_inconsistency("a"), _build_inconsistency("b")])


def test_an_invalid_network_values_error_survives_a_pickle_round_trip() -> None:
    error = _build_error()

    rebuilt = pickle.loads(pickle.dumps(error))

    assert rebuilt.inconsistencies == error.inconsistencies
    assert str(rebuilt) == str(error)


def test_an_invalid_network_values_error_survives_a_copy() -> None:
    error = _build_error()

    rebuilt = copy.copy(error)

    assert rebuilt.inconsistencies == error.inconsistencies
    assert str(rebuilt) == str(error)


def test_an_invalid_network_values_error_refuses_an_empty_list_of_problems() -> None:
    with pytest.raises(ValueError, match="at least one problem"):
        InvalidNetworkValuesError([])


def test_the_summary_counts_the_problems() -> None:
    assert _build_error().summary == "the network holds 2 problems"
    assert InvalidNetworkValuesError([_build_inconsistency("a")]).summary == (
        "the network holds 1 problem"
    )
