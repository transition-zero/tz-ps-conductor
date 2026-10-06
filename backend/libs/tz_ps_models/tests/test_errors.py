from __future__ import annotations

import copy
import pickle

import pytest
import tz_ps_models
from tz_ps_models import InvalidNetworkValuesError
from tz_ps_models import errors as models_errors
from tz_ps_models.parameter import ReferenceStrength
from tz_ps_models.references import UnresolvedReference


def _build_error() -> InvalidNetworkValuesError:
    Inconsistency = models_errors.Inconsistency  # noqa: N806
    reference = UnresolvedReference(
        "Generator", "wind", "bus", "ghost", ("Bus",), ReferenceStrength.REQUIRED
    )
    count = Inconsistency(
        "Generator", "solar", "p_max_pu", "holds 2 values, but the network has 3 timesteps"
    )
    return InvalidNetworkValuesError([count, reference])


def test_an_invalid_network_values_error_survives_a_pickle_round_trip() -> None:
    error = _build_error()

    rebuilt = pickle.loads(pickle.dumps(error))

    assert rebuilt.problems == error.problems
    assert [problem.location for problem in rebuilt.problems] == [
        "Generator.solar.p_max_pu",
        "Generator.wind.bus",
    ]
    assert str(rebuilt) == str(error)


def test_an_invalid_network_values_error_survives_a_copy() -> None:
    error = _build_error()

    rebuilt = copy.copy(error)

    assert rebuilt.problems == error.problems
    assert str(rebuilt) == str(error)


def test_an_invalid_network_values_error_refuses_an_empty_list_of_problems() -> None:
    with pytest.raises(ValueError, match="at least one problem"):
        InvalidNetworkValuesError([])


def test_the_summary_counts_the_problems() -> None:
    error = _build_error()

    assert error.summary == "the network holds 2 problems"
    assert InvalidNetworkValuesError(error.problems[:1]).summary == "the network holds 1 problem"


def test_the_message_gives_the_summary_and_every_problem() -> None:
    message = str(_build_error())

    assert message.startswith("the network holds 2 problems")
    assert "Generator.solar.p_max_pu holds 2 values" in message
    assert "Generator.wind.bus names Bus 'ghost'" in message


def test_value_kind_error_is_no_longer_part_of_the_package() -> None:
    assert not hasattr(tz_ps_models, "ValueKindError")
    assert not hasattr(models_errors, "ValueKindError")
    assert "ValueKindError" not in tz_ps_models.__all__
