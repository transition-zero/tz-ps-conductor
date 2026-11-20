from __future__ import annotations

import pytest
from tz_ps_calliope.registry import load_registry
from tz_ps_expressions import find_built_in, find_measure


@pytest.mark.parametrize(
    ("measure", "source"),
    [
        ("optimal_capacity", "flow_cap"),
        ("supply", "flow_out"),
        ("withdrawal", "flow_in"),
        ("capex", "cost"),
        ("opex", "cost"),
        ("capacity_factor", "capacity_factor"),
    ],
)
def test_a_measure_on_calliope_is_in_the_unit_the_registry_gives_its_source(
    measure: str, source: str
) -> None:
    # Arrange
    declared = find_measure(measure) or find_built_in(measure)
    assert declared is not None

    # Act
    unit = declared.get_unit("calliope")

    # Assert
    assert unit == load_registry().entries[source].unit
