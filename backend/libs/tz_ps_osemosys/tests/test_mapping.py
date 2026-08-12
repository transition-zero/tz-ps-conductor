"""Placing one OSeMOSYS parameter: which component, which coordinates, which kind."""

from __future__ import annotations

import pytest


@pytest.mark.parametrize(
    ("parameter", "indices", "component_type", "naming_column", "coordinates", "varies"),
    [
        # A technology's cost: the technology owns it, region pins it, year varies.
        (
            "CapitalCost",
            ("REGION", "TECHNOLOGY", "YEAR"),
            "technology",
            "TECHNOLOGY",
            ("REGION",),
            True,
        ),
        (
            "CapacityFactor",
            ("REGION", "TECHNOLOGY", "TIMESLICE", "YEAR"),
            "technology",
            "TECHNOLOGY",
            ("REGION", "TIMESLICE"),
            True,
        ),
        # No year axis at all: a constant, not a run of identical values.
        (
            "OperationalLife",
            ("REGION", "TECHNOLOGY"),
            "technology",
            "TECHNOLOGY",
            ("REGION",),
            False,
        ),
        # tz-osemosys calls a fuel a commodity; OSeMOSYS's set is FUEL.
        (
            "SpecifiedAnnualDemand",
            ("REGION", "FUEL", "YEAR"),
            "commodity",
            "FUEL",
            ("REGION",),
            True,
        ),
        # Belongs to no entity - it is the time definition's.
        ("YearSplit", ("TIMESLICE", "YEAR"), "time_definition", None, ("TIMESLICE",), True),
        # Belongs to no entity and has no year axis.
        ("DiscountRate", ("REGION",), "model", None, ("REGION",), False),
    ],
)
def test_a_parameter_is_placed_by_its_index_sets(
    parameter: str,
    indices: tuple[str, ...],
    component_type: str,
    naming_column: str | None,
    coordinates: tuple[str, ...],
    varies: bool,
) -> None:
    from tz_ps_osemosys.mapping import placement

    placed = placement(parameter, indices)
    assert placed.component_type == component_type
    assert placed.naming_column == naming_column
    assert tuple(name for _, name in placed.coordinates) == coordinates
    assert placed.varies_over_time is varies


def test_a_trade_links_two_regions_under_distinct_coordinate_names() -> None:
    # OSeMOSYS draws both of TradeRoute's regions from the single REGION set and
    # gives the second no name; otoole's configuration calls its column _REGION.
    # The coordinate takes the registry's name so the two ends are addressable.
    from tz_ps_osemosys.mapping import placement

    placed = placement("TradeRoute", ("REGION", "_REGION", "FUEL", "YEAR"))

    assert placed.component_type == "trade"
    assert placed.naming_column == "FUEL"
    # The column read from a row, and the name the coordinate takes.
    assert placed.coordinates == (("REGION", "REGION"), ("_REGION", "LINKED_REGION"))
    assert placed.varies_over_time is True
