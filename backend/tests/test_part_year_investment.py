from __future__ import annotations

import warnings

import pytest
import tz_ps_pypsa
from tz_ps_models.errors import PartYearInvestmentWarning

from tz_ps_composer import Network, Project

_TIMESTEPS = ["2030-01-01T00:00:00", "2030-01-01T03:00:00", "2030-01-01T06:00:00"]
_WARNING = "investment costs are charged for 3 of the year's 8760 hours"


def _build_network(name: str) -> Network:
    network = Network(name, tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = _TIMESTEPS
    network.add_component("Bus", "electricity")
    network.add_component(
        "Generator", "gas", bus="electricity", p_nom_extendable=True, overnight_cost=800_000.0
    )
    network.snapshot_weightings = {"objective": [3.0] * len(_TIMESTEPS)}
    return network


def test_a_slice_of_a_network_object_warns_of_part_year_investment() -> None:
    network = _build_network("baseline")

    with pytest.warns(PartYearInvestmentWarning, match=_WARNING):
        network.slice_timesteps(_TIMESTEPS[:1])


def test_a_slice_of_a_stored_network_warns_of_part_year_investment() -> None:
    # Arrange
    project = Project.create("acme")
    project.save_network(_build_network("baseline"), title="create")

    # Act
    with pytest.warns(PartYearInvestmentWarning, match=_WARNING):
        project.slice_timesteps("baseline", _TIMESTEPS[:1], title="slice")


def test_a_slice_of_a_stored_network_that_invests_nothing_does_not_warn() -> None:
    # Arrange
    project = Project.create("acme")
    network = Network("baseline", tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = _TIMESTEPS
    network.add_component("Bus", "electricity")
    network.add_component("Generator", "gas", bus="electricity", p_nom_extendable=True)
    network.snapshot_weightings = {"objective": [3.0] * len(_TIMESTEPS)}
    project.save_network(network, title="create")

    # Act
    with warnings.catch_warnings():
        warnings.simplefilter("error", PartYearInvestmentWarning)
        project.slice_timesteps("baseline", _TIMESTEPS[:1], title="slice")
