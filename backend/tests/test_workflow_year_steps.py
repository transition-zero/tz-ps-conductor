from __future__ import annotations

from collections.abc import Callable
from typing import Any, Final

import numpy as np
import pandas as pd
import pytest
import tz_ps_calliope
import tz_ps_pypsa
from tz_ps_pypsa.models import Generator, StorageUnit, Store
from tz_ps_workflow.errors import (
    BuildYearsNotSupportedError,
    TimestepNotADateError,
    YearNotOnTimeAxisError,
)
from tz_ps_workflow.steps import add_built_assets, list_years, slice_year

from tz_ps_conductor.errors import DuplicateComponentError
from tz_ps_conductor.network import Network

_HOURS_OF_2027: Final = 8_760
_HOURS_OF_2028: Final = 8_784


def _build_hourly_network(first_year: int, last_year: int) -> Network:
    """A solve can build solar, and its availability rises through the axis."""
    network = Network(name="years", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.set_timesteps(
        pd.date_range(f"{first_year}-01-01", f"{last_year}-12-31 23:00", freq="h")
    )
    network.add_component("Bus", "bus")
    availability = np.linspace(0.0, 1.0, len(network.timesteps))
    network.add_component(
        "Generator", "solar", bus="bus", p_nom_extendable=True, p_max_pu=availability, lifetime=25.0
    )
    return network


def _build_yearly_network(*assets: tuple[str, str, dict[str, Any]]) -> Network:
    """One timestep in each year from 2025 to 2031, and a grid that is never retired."""
    network = Network(name="years", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = [f"{year}-01-01" for year in range(2025, 2032)]
    network.add_component("Bus", "bus")
    network.add_component("Generator", "grid", bus="bus", p_nom=100.0)
    for component_type, name, attributes in assets:
        network.add_component(component_type, name, bus="bus", **attributes)
    return network


def _build_solved_network(network: Network, built: dict[tuple[str, str], float]) -> Network:
    document: dict[str, Any] = network.model_dump()
    document["status"] = "succeeded"
    document["parameters"] += [
        {
            "component_type": component_type,
            "component_name": name,
            "attribute": "e_nom_opt" if component_type == "Store" else "p_nom_opt",
            "value_kind": "constant",
            "values": [capacity],
        }
        for (component_type, name), capacity in built.items()
    ]
    return Network.parse_model(document)


def _list_names(network: Network) -> list[str]:
    return [component.name for component in network.components]


def test_list_years_answers_each_calendar_year_of_the_time_axis_in_order() -> None:
    # Arrange
    network = Network(name="years", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = [
        "2025-01-01 00:00:00",
        "2025-12-31T23:00",
        "2026-01-01",
        "2027-12-31 23:00:00-05:00",
    ]

    # Act
    years = list_years(network)

    # Assert
    assert years == (2025, 2026, 2027)


@pytest.mark.parametrize(
    "call",
    [list_years, lambda network: slice_year(network, year=2025)],
    ids=["list_years", "slice_year"],
)
def test_a_year_step_refuses_a_timestep_that_is_not_a_date(
    call: Callable[[Network], object],
) -> None:
    # Arrange
    network = Network(name="years", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = ["2025-01-01 00:00:00", "t1"]

    # Act and assert
    with pytest.raises(TimestepNotADateError, match="'t1'"):
        call(network)


def test_slice_year_keeps_the_8784_timesteps_of_2028_in_a_new_network_and_leaves_its_input() -> (
    None
):
    # Arrange
    network = _build_hourly_network(2027, 2029)
    digest = network.model.hash_content()

    # Act
    sliced = slice_year(network, year=2028)

    # Assert
    assert len(sliced.timesteps) == _HOURS_OF_2028
    assert (sliced.timesteps[0], sliced.timesteps[-1]) == (
        "2028-01-01 00:00:00",
        "2028-12-31 23:00:00",
    )
    held = network.get_component_handle("Generator", "solar").find_value("p_max_pu")
    cut = sliced.get_component_handle("Generator", "solar").find_value("p_max_pu")
    assert isinstance(held, np.ndarray) and isinstance(cut, np.ndarray)
    np.testing.assert_array_equal(cut, held[_HOURS_OF_2027 : _HOURS_OF_2027 + _HOURS_OF_2028])
    assert network.model.hash_content() == digest


def test_slice_year_refuses_a_year_that_holds_no_timestep() -> None:
    # Arrange
    network = _build_hourly_network(2027, 2028)

    # Act and assert
    with pytest.raises(YearNotOnTimeAxisError, match="'years'.*2029"):
        slice_year(network, year=2029)


def test_slice_year_removes_a_fixed_asset_outside_its_life_and_keeps_each_extendable_asset() -> (
    None
):
    # Arrange
    network = _build_yearly_network(
        ("StorageUnit", "battery", {"p_nom_extendable": True, "build_year": 2031, "lifetime": 5.0}),
        ("StorageUnit", "battery-2025", {"p_nom": 12.5, "build_year": 2025, "lifetime": 5.0}),
    )

    # Act
    in_its_last_year = slice_year(network, year=2029)
    after_its_life = slice_year(network, year=2030)

    # Assert
    assert _list_names(in_its_last_year) == ["battery", "battery-2025", "bus", "grid"]
    assert _list_names(after_its_life) == ["battery", "bus", "grid"]
    assert _list_names(network) == ["battery", "battery-2025", "bus", "grid"]
    kept = in_its_last_year.find_component(StorageUnit, "battery")
    assert kept is not None and (kept.build_year, kept.p_nom_extendable) == (2031, True)


def test_add_built_assets_adds_a_fixed_copy_of_each_built_asset_named_for_its_year() -> None:
    # Arrange
    network = _build_hourly_network(2027, 2028)
    network.add_component("Generator", "wind", bus="bus", p_nom_extendable=True)
    network.add_component("Store", "hydrogen", bus="bus", e_nom_extendable=True, lifetime=30.0)
    cut = slice_year(network, year=2027)
    built = {("Generator", "solar"): 30.0, ("Generator", "wind"): 0.0, ("Store", "hydrogen"): 40.0}
    solved = _build_solved_network(cut, built)

    # Act
    carried = add_built_assets(network, solved, year=2027)

    # Assert
    assert carried is network
    assert "wind-2027" not in _list_names(network)
    solar = network.find_component(Generator, "solar-2027")
    hydrogen = network.find_component(Store, "hydrogen-2027")
    assert solar is not None and hydrogen is not None
    assert (solar.p_nom, solar.p_nom_extendable, solar.build_year, solar.lifetime) == (
        30.0,
        False,
        2027,
        25.0,
    )
    assert (hydrogen.e_nom, hydrogen.e_nom_extendable, hydrogen.build_year, hydrogen.lifetime) == (
        40.0,
        False,
        2027,
        30.0,
    )
    availability = solar.find_value("p_max_pu")
    assert isinstance(availability, np.ndarray) and len(availability) == len(network.timesteps)


def test_add_built_assets_refuses_a_copy_whose_name_the_network_holds_and_adds_nothing() -> None:
    # Arrange
    network = _build_yearly_network(
        ("StorageUnit", "battery", {"p_nom_extendable": True}),
        ("Generator", "solar", {"p_nom_extendable": True}),
        ("Generator", "solar-2025", {"p_nom": 5.0}),
    )
    built = {("StorageUnit", "battery"): 12.5, ("Generator", "solar"): 30.0}
    solved = _build_solved_network(slice_year(network, year=2025), built)

    # Act and assert
    with pytest.raises(DuplicateComponentError, match="'solar-2025'"):
        add_built_assets(network, solved, year=2025)
    assert "battery-2025" not in _list_names(network)


@pytest.mark.parametrize(
    "call",
    [
        list_years,
        lambda network: slice_year(network, year=2025),
        lambda network: add_built_assets(network, network, year=2025),
    ],
    ids=["list_years", "slice_year", "add_built_assets"],
)
def test_each_year_step_refuses_a_network_whose_framework_has_no_build_years(
    call: Callable[[Network], object],
) -> None:
    # Arrange
    network = Network(name="plan", framework=tz_ps_calliope.FRAMEWORK_NAME)
    network.timesteps = ["2025-01-01 00:00:00"]

    # Act and assert
    with pytest.raises(BuildYearsNotSupportedError, match=f"'{tz_ps_calliope.FRAMEWORK_NAME}'"):
        call(network)
