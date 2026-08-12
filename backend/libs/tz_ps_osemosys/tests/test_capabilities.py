"""Which OSeMOSYS values may vary over time, derived from the registry."""

from __future__ import annotations

import pytest


@pytest.mark.parametrize(
    ("parameter", "varies"),
    [
        ("CapitalCost", True),
        ("CapacityFactor", True),
        ("InputActivityRatio", True),
        ("OperationalLife", False),
        ("CapacityToActivityUnit", False),
        ("DiscountRate", False),
    ],
)
def test_a_parameter_varies_over_time_exactly_when_it_is_indexed_by_year(
    parameter: str, varies: bool
) -> None:
    from tz_ps_osemosys.capabilities import varies_over_time

    assert varies_over_time(parameter) is varies


def test_the_capable_attributes_of_a_component_type_come_from_the_registry() -> None:
    from tz_ps_osemosys.capabilities import series_capable

    technology = series_capable("technology")
    assert "CapitalCost" in technology
    assert "OperationalLife" not in technology
    # A parameter another entity owns is not this one's to carry.
    assert "TradeRoute" not in technology
