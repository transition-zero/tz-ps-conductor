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
    ("unit", "expected"),
    [
        ("MWh", TimeWeighting("generators", is_weighted=True)),
        ("currency", TimeWeighting("objective", is_weighted=True)),
    ],
    ids=["energy", "money"],
)
def test_a_measure_is_stored_weighted_so_it_sums_over_time(
    unit: str, expected: TimeWeighting
) -> None:
    assert build_measure_weighting("generators", unit) == expected
