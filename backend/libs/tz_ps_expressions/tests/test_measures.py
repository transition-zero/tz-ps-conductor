from __future__ import annotations

from tz_ps_expressions import MEASURES, find_measure, list_framework_measures
from tz_ps_expressions._functions import list_functions


def test_every_measure_is_a_results_function_both_parsers_know() -> None:
    assert {measure.name for measure in MEASURES} <= list_functions("results")


def test_the_first_measures_carry_their_base_units_and_dimensions() -> None:
    declared = {measure.name: (measure.unit, measure.dimensions) for measure in MEASURES}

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


def test_pypsa_provides_every_measure_so_far() -> None:
    assert list_framework_measures("PyPSA") == list(MEASURES)


def test_a_built_in_is_not_a_measure() -> None:
    assert find_measure("capacity_factor") is None
