import math

import pytest

from tests.acceptance.dsl.series import _parse_sets


def test_a_value_in_scientific_notation_is_read_whole() -> None:
    assert _parse_sets('the p_set of load "demand" to 1e-3, -2.5E+2') == {
        ("Load", "demand", "p_set"): [0.001, -250.0]
    }


def test_each_series_of_a_change_is_read_with_its_values() -> None:
    found = _parse_sets(
        'the p_set of load "demand" to NaN, 20 and the p_max_pu of generator "gas" to '
        "Infinity, -Infinity"
    )

    assert list(found) == [("Load", "demand", "p_set"), ("Generator", "gas", "p_max_pu")]
    assert math.isnan(found[("Load", "demand", "p_set")][0])
    assert found[("Generator", "gas", "p_max_pu")] == [math.inf, -math.inf]


@pytest.mark.parametrize(
    "series",
    [
        'the p_set of load "demand" to 30; 20',
        'the p_set of load "demand" to 30, 20, and the p_max_pu of generator "gas" to 1, 1',
        'set the p_set of load "demand" to 30, 20',
    ],
)
def test_text_left_over_from_a_change_is_refused(series: str) -> None:
    with pytest.raises(ValueError, match="names no series set"):
        _parse_sets(series)
