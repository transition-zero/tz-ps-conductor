from __future__ import annotations

import warnings
from datetime import datetime, timedelta
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_models import (
    Parameter,
    TimestepGaps,
    TimestepGapsWarning,
    UnscaledInvestment,
    ValueKind,
)
from tz_ps_models.errors import UnscaledInvestmentWarning

from tz_ps_conductor import Network, Project

_HOURS_IN_A_WEEK = 168
_YEAR = [(datetime(2030, 1, 1) + timedelta(hours=hour)).isoformat() for hour in range(8760)]
_WEEK = _YEAR[:_HOURS_IN_A_WEEK]
_CHARGED_IN_FULL = (
    "investment costs are charged in full, and the timesteps now stand for 168 hours, "
    "down from 8760"
)


def _build_network(component_type: str = "Generator", **attributes: Any) -> Network:
    network = Network("baseline", tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = _YEAR
    network.add_component("Bus", "electricity")
    network.add_component(component_type, "plant", bus="electricity", **attributes)
    return network


@pytest.mark.parametrize(
    ("component_type", "switch"),
    [("Generator", "p_nom_extendable"), ("Store", "e_nom_extendable")],
)
def test_a_year_cut_to_a_week_warns_that_the_capital_cost_is_charged_in_full(
    component_type: str, switch: str
) -> None:
    # Arrange
    project = Project.create("acme")
    network = _build_network(component_type, **{switch: True}, capital_cost=90_000.0)
    project.save_network(network, title="create")

    # Act
    with pytest.warns(UnscaledInvestmentWarning, match=_CHARGED_IN_FULL):
        sliced = project.slice_timesteps("baseline", _WEEK, title="slice")

    # Assert
    assert sliced.unscaled_investment == UnscaledInvestment(168.0, 8760.0, "objective")


def test_a_switch_held_as_a_constant_parameter_warns_that_the_capital_cost_is_charged_in_full() -> (
    None
):
    # Arrange
    network = _build_network(capital_cost=90_000.0)
    network.list_components("Generator")[-1].set_parameter(
        Parameter(attribute="p_nom_extendable", value_kind=ValueKind.CONSTANT, values=[1.0])
    )

    # Act, Assert
    with pytest.warns(UnscaledInvestmentWarning, match=_CHARGED_IN_FULL):
        network.slice_timesteps(_WEEK)


def test_a_switch_held_as_a_constant_parameter_of_zero_does_not_warn() -> None:
    # Arrange
    network = _build_network(p_nom_extendable=True, capital_cost=90_000.0)
    network.list_components("Generator")[-1].set_parameter(
        Parameter(attribute="p_nom_extendable", value_kind=ValueKind.CONSTANT, values=[0.0])
    )

    # Act, Assert
    with warnings.catch_warnings():
        warnings.simplefilter("error", UnscaledInvestmentWarning)
        network.slice_timesteps(_WEEK)


def test_a_network_object_cut_to_a_week_warns_that_the_capital_cost_is_charged_in_full() -> None:
    network = _build_network(p_nom_extendable=True, capital_cost=90_000.0)

    with pytest.warns(UnscaledInvestmentWarning, match=_CHARGED_IN_FULL):
        network.slice_timesteps(_WEEK)


@pytest.mark.parametrize(
    "attributes",
    [
        pytest.param({"p_nom_extendable": True}, id="no capital cost"),
        pytest.param({"p_nom_extendable": True, "capital_cost": 0.0}, id="a capital cost of 0"),
        pytest.param({"capital_cost": 90_000.0}, id="a capacity the solve does not choose"),
        pytest.param(
            {"p_nom_extendable": True, "capital_cost": 90_000.0, "overnight_cost": 1e6},
            id="an overnight cost, which the solve charges instead",
        ),
        pytest.param(
            {"p_nom_extendable": True, "capital_cost": 90_000.0, "active": False},
            id="an asset that is not active",
        ),
    ],
)
def test_a_year_cut_to_a_week_does_not_warn_where_the_solve_charges_no_capital_cost(
    attributes: dict[str, Any],
) -> None:
    # Arrange
    project = Project.create("acme")
    project.save_network(_build_network(**attributes), title="create")

    # Act
    with warnings.catch_warnings():
        warnings.simplefilter("error", UnscaledInvestmentWarning)
        sliced = project.slice_timesteps("baseline", _WEEK, title="slice")

    # Assert
    assert sliced.unscaled_investment is None


@pytest.mark.parametrize(
    ("warning", "keep"),
    [
        pytest.param(UnscaledInvestmentWarning, _WEEK, id="unscaled investment"),
        pytest.param(TimestepGapsWarning, [_YEAR[0], _YEAR[2]], id="a gap"),
    ],
)
def test_a_warning_raised_as_an_error_leaves_the_network_object_whole(
    warning: type[Warning], keep: list[str]
) -> None:
    # Arrange
    network = _build_network(p_nom_extendable=True, capital_cost=90_000.0)

    # Act
    with warnings.catch_warnings():
        warnings.simplefilter("error", warning)
        with pytest.raises(warning):
            network.slice_timesteps(keep)

    # Assert
    assert network.timesteps == tuple(_YEAR)


def test_a_constant_extendable_switch_enables_the_investment_warning() -> None:
    network = _build_network(capital_cost=90_000.0)
    plant = network.find_component("Generator", "plant")
    assert plant is not None
    network.set_parameter(
        plant, Parameter(attribute="p_nom_extendable", value_kind=ValueKind.CONSTANT, values=(1.0,))
    )
    with pytest.warns(UnscaledInvestmentWarning, match=_CHARGED_IN_FULL):
        network.slice_timesteps(_WEEK)


def test_a_capital_cost_curve_warns_when_one_of_its_costs_is_not_zero() -> None:
    network = _build_network(p_nom_extendable=True)
    network.get_component_handle("Generator", "plant").set_curve(
        capital_cost={0.0: 0.0, 100.0: 90_000.0}
    )

    with pytest.warns(UnscaledInvestmentWarning, match=_CHARGED_IN_FULL):
        network.slice_timesteps(_WEEK)


def test_a_capital_cost_curve_of_zeros_does_not_warn() -> None:
    # Arrange
    network = _build_network(p_nom_extendable=True)
    network.get_component_handle("Generator", "plant").set_curve(
        capital_cost={0.0: 0.0, 100.0: 0.0}
    )

    # Act
    with warnings.catch_warnings():
        warnings.simplefilter("error", UnscaledInvestmentWarning)
        network.slice_timesteps(_WEEK)

    # Assert
    assert network.timesteps == tuple(_WEEK)


def test_a_slice_that_drops_only_hours_of_no_weight_does_not_warn() -> None:
    # Arrange
    project = Project.create("acme")
    network = _build_network(p_nom_extendable=True, capital_cost=90_000.0)
    network.snapshot_weightings = {"objective": [1.0] * _HOURS_IN_A_WEEK + [0.0] * (8760 - 168)}
    project.save_network(network, title="create")

    # Act
    with warnings.catch_warnings():
        warnings.simplefilter("error", UnscaledInvestmentWarning)
        sliced = project.slice_timesteps("baseline", _WEEK, title="slice")

    # Assert
    assert sliced.unscaled_investment is None


def test_a_keep_that_leaves_gaps_warns_and_counts_them() -> None:
    # Arrange
    project = Project.create("acme")
    project.save_network(_build_network(), title="create")
    keep = [*_YEAR[:24], *_YEAR[48:72], *_YEAR[8000:8024]]

    # Act
    with pytest.warns(TimestepGapsWarning, match="leave a gap at 2 places"):
        sliced = project.slice_timesteps("baseline", keep, title="slice")

    # Assert
    assert sliced.gaps == TimestepGaps(2)


@pytest.mark.parametrize(
    ("warning", "attributes", "keep"),
    [
        pytest.param(
            UnscaledInvestmentWarning,
            {"p_nom_extendable": True, "capital_cost": 90_000.0},
            _WEEK,
            id="unscaled investment",
        ),
        pytest.param(TimestepGapsWarning, {}, [_YEAR[0], _YEAR[2]], id="a gap"),
    ],
)
def test_a_network_object_whose_slice_warning_a_filter_raises_keeps_its_timesteps(
    warning: type[Warning], attributes: dict[str, Any], keep: list[str]
) -> None:
    # Arrange
    network = _build_network(**attributes)

    # Act
    with warnings.catch_warnings():
        warnings.simplefilter("error", warning)
        with pytest.raises(warning):
            network.slice_timesteps(keep)

    # Assert
    assert network.timesteps == tuple(_YEAR)


def test_a_network_object_whose_keep_leaves_a_gap_warns() -> None:
    network = _build_network()

    with pytest.warns(TimestepGapsWarning, match="leave a gap at 1 place,"):
        network.slice_timesteps([_YEAR[0], _YEAR[2]])


def test_a_keep_that_cuts_only_the_start_and_the_end_leaves_no_gap() -> None:
    # Arrange
    project = Project.create("acme")
    project.save_network(_build_network(), title="create")

    # Act
    with warnings.catch_warnings():
        warnings.simplefilter("error", TimestepGapsWarning)
        sliced = project.slice_timesteps("baseline", _YEAR[24:48], title="slice")

    # Assert
    assert sliced.gaps is None
