from __future__ import annotations

import pytest
from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.registry import load_registry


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
    framework = CalliopeFramework()
    declared = framework.find_measure(measure) or framework.find_built_in(measure)
    assert declared is not None

    # Act
    unit = declared.unit

    # Assert
    assert unit == load_registry().entries[source].unit
