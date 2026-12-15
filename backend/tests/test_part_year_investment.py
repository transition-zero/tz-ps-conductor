from __future__ import annotations

import warnings
from typing import Any

import pytest
import tz_ps_models.framework as framework_registry
import tz_ps_pypsa
from tz_ps_models import NetworkDocument, NetworkKey, PartYearInvestment
from tz_ps_models.errors import PartYearInvestmentWarning
from tz_ps_testing.stub_framework import StubFramework

from tz_ps_conductor import Network, Project
from tz_ps_conductor.dependencies import get_warehouse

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


def test_a_network_object_whose_part_year_warning_a_filter_raises_keeps_its_timesteps() -> None:
    # Arrange
    network = _build_network("baseline")

    # Act
    with warnings.catch_warnings():
        warnings.simplefilter("error", PartYearInvestmentWarning)
        with pytest.raises(PartYearInvestmentWarning):
            network.slice_timesteps(_TIMESTEPS[:1])

    # Assert
    assert network.timesteps == tuple(_TIMESTEPS)


def test_a_slice_of_a_stored_network_warns_of_part_year_investment() -> None:
    # Arrange
    project = Project.create("acme")
    project.save_network(_build_network("baseline"), title="create")

    # Act
    with pytest.warns(PartYearInvestmentWarning, match=_WARNING):
        sliced = project.slice_timesteps("baseline", _TIMESTEPS[:1], title="slice")

    # Assert
    assert sliced.part_year_investment == PartYearInvestment(3.0, "objective")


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
        sliced = project.slice_timesteps("baseline", _TIMESTEPS[:1], title="slice")

    # Assert
    assert sliced.part_year_investment is None


def test_a_slice_of_a_stored_network_decides_its_warning_before_the_write(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    project = Project.create("acme")
    parent = project.save_network(_build_network("baseline"), title="create").version_id
    networks = get_warehouse().networks
    read = networks.get_document

    def _read_only_the_parent(key: NetworkKey, **kwargs: Any) -> NetworkDocument:
        if kwargs.get("version_id") != parent:
            raise AssertionError("the slice read a version other than the one it cut")
        return read(key, **kwargs)

    monkeypatch.setattr(networks, "get_document", _read_only_the_parent)

    # Act
    with pytest.warns(PartYearInvestmentWarning, match=_WARNING):
        project.slice_timesteps("baseline", _TIMESTEPS[:1], title="slice")


class _TolledFramework(StubFramework):
    def __init__(self, money_weighting_name: str | None, part_year_cost: str | None) -> None:
        super().__init__("acme-fw")
        self._money_weighting_name = money_weighting_name
        self._part_year_cost = part_year_cost

    @property
    def snapshot_weighting_names(self) -> tuple[str, ...]:
        return ("toll_hours",)

    @property
    def money_weighting_name(self) -> str | None:
        return self._money_weighting_name

    @property
    def part_year_cost_attribute(self) -> str | None:
        return self._part_year_cost


def test_a_slice_of_a_stored_network_warns_by_the_weighting_its_framework_names(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setitem(
        framework_registry._frameworks, "acme-fw", _TolledFramework("toll_hours", "p_max_pu")
    )
    project = Project.create("acme")
    network = Network("baseline", "acme-fw")
    network.timesteps = _TIMESTEPS
    network.add_component("Generator", "gas", p_max_pu=0.5)
    network.snapshot_weightings = {"toll_hours": [3.0] * len(_TIMESTEPS)}
    project.save_network(network, title="create")

    # Act
    with pytest.warns(PartYearInvestmentWarning, match=_WARNING):
        sliced = project.slice_timesteps("baseline", _TIMESTEPS[:1], title="slice")

    # Assert
    assert sliced.part_year_investment == PartYearInvestment(3.0, "toll_hours")


@pytest.mark.parametrize(
    ("money_weighting_name", "part_year_cost"), [("toll_hours", None), (None, "p_max_pu")]
)
def test_a_slice_of_a_network_whose_framework_charges_no_part_of_a_year_reads_no_document(
    monkeypatch: pytest.MonkeyPatch,
    money_weighting_name: str | None,
    part_year_cost: str | None,
) -> None:
    # Arrange
    monkeypatch.setitem(
        framework_registry._frameworks,
        "acme-fw",
        _TolledFramework(money_weighting_name, part_year_cost),
    )
    project = Project.create("acme")
    network = Network("baseline", "acme-fw")
    network.timesteps = _TIMESTEPS
    project.save_network(network, title="create")
    monkeypatch.setattr(get_warehouse().networks, "get_document", _refuse)

    # Act
    project.slice_timesteps("baseline", _TIMESTEPS[:1], title="slice")

    # Assert
    assert project.get_network_record("baseline").timesteps == tuple(_TIMESTEPS[:1])


def _refuse(*args: object, **kwargs: object) -> Any:
    raise AssertionError("the slice read the network's document")


def test_a_slice_that_keeps_every_label_answers_the_part_year_investment_it_holds() -> None:
    # Arrange
    project = Project.create("acme")
    project.save_network(_build_network("baseline"), title="create")

    # Act
    with pytest.warns(PartYearInvestmentWarning, match="charged for 9 of the year's"):
        kept = project.slice_timesteps("baseline", _TIMESTEPS, title="slice")

    # Assert
    assert kept.part_year_investment == PartYearInvestment(9.0, "objective")


def test_a_slice_whose_warning_is_raised_as_an_error_writes_no_version() -> None:
    # Arrange
    project = Project.create("acme")
    parent = project.save_network(_build_network("baseline"), title="create")

    # Act
    with warnings.catch_warnings():
        warnings.simplefilter("error", PartYearInvestmentWarning)
        with pytest.raises(PartYearInvestmentWarning, match=_WARNING):
            project.slice_timesteps("baseline", _TIMESTEPS[:1], title="slice")

    # Assert
    assert project.get_network_record("baseline").version == parent
