from __future__ import annotations

from tz_ps_pypsa import PyPSAFramework


def test_the_first_measures_carry_their_base_units_and_dimensions() -> None:
    declared = {
        measure.name: (measure.unit, measure.dimensions) for measure in PyPSAFramework().measures
    }

    assert declared == {
        "optimal_capacity": ("MW", ("components",)),
        "installed_capacity": ("MW", ("components",)),
        "optimal_energy_capacity": ("MWh", ("components",)),
        "installed_energy_capacity": ("MWh", ("components",)),
        "supply": ("MWh", ("components", "time")),
        "withdrawal": ("MWh", ("components", "time")),
        "capex": ("currency", ("components",)),
        "opex": ("currency", ("components", "time")),
        "start_up_opex": ("currency", ("components", "time")),
        "shut_down_opex": ("currency", ("components", "time")),
        "revenue": ("currency", ("components", "time")),
        "congestion_rent": ("currency", ("components", "time")),
        "load_weighted_price": ("currency/MWh", ("components",)),
    }


def test_a_built_in_is_not_a_measure() -> None:
    assert PyPSAFramework().find_measure("capacity_factor") is None
