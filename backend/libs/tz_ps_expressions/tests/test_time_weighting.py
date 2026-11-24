from __future__ import annotations

import pytest
from tz_ps_expressions import TimeWeighting, build_time_weighting


@pytest.mark.parametrize(
    ("component_type", "name", "measure_unit", "expected"),
    [
        ("Generator", "p", None, TimeWeighting("generators", is_weighted=False)),
        ("Bus", "marginal_price", None, TimeWeighting("objective", is_weighted=False)),
        ("Generator", "supply", "MWh", TimeWeighting("generators", is_weighted=True)),
        ("Generator", "revenue", "currency", TimeWeighting("objective", is_weighted=True)),
    ],
    ids=["attribute", "price", "energy-measure", "money-measure"],
)
def test_a_value_is_reduced_over_time_by_the_weighting_the_engine_uses(
    component_type: str, name: str, measure_unit: str | None, expected: TimeWeighting
) -> None:
    assert build_time_weighting(component_type, name, "generators", measure_unit) == expected
