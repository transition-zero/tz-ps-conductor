from __future__ import annotations

import pytest
from tz_ps_expressions import TimeWeighting, build_measure_weighting, build_time_weighting


@pytest.mark.parametrize(
    ("component_type", "name", "expected"),
    [
        ("Generator", "p", TimeWeighting("generators", is_weighted=False)),
        ("Bus", "marginal_price", TimeWeighting("objective", is_weighted=False)),
    ],
    ids=["attribute", "price"],
)
def test_an_attribute_takes_its_weighted_mean_by_the_weighting_the_engine_uses(
    component_type: str, name: str, expected: TimeWeighting
) -> None:
    assert build_time_weighting(component_type, name, "generators") == expected


@pytest.mark.parametrize(
    ("is_money", "expected"),
    [
        (False, TimeWeighting("generators", is_weighted=True)),
        (True, TimeWeighting("objective", is_weighted=True)),
    ],
    ids=["energy", "money"],
)
def test_a_measure_is_stored_weighted_so_it_sums_over_time(
    is_money: bool, expected: TimeWeighting
) -> None:
    assert build_measure_weighting("generators", is_money=is_money) == expected
