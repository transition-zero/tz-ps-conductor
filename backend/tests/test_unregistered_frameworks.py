from __future__ import annotations

import warnings
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pypsa
import pytest
import tz_ps_models.framework as framework_registry
import tz_ps_pypsa
from tz_ps_models import ComponentModel, Framework
from tz_ps_models.errors import (
    UndeclaredComponentWarning,
    UnknownFrameworkError,
    UnsupportedFrameworkWarning,
    ValueCountError,
)
from tz_ps_pypsa.models import Bus

from tests.conftest import StubFramework
from tests.support.held_values import normalise_held_value
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

RegisterStub = Callable[[str], Framework]
Unregister = Callable[[str], None]

_UNSUPPORTED = "my-pypsa"
_TIMESTEPS = ["t0", "t1", "t2"]


@pytest.fixture
def opted_in(monkeypatch: pytest.MonkeyPatch) -> str:
    # A copy of the registry, so monkeypatch removes the opt-in when the test ends.
    monkeypatch.setattr(framework_registry, "_frameworks", dict(framework_registry._frameworks))
    with pytest.warns(UnsupportedFrameworkWarning, match=_UNSUPPORTED):
        Framework.register_unsupported(_UNSUPPORTED)
    return _UNSUPPORTED


def _parse_warning_on(document: dict[str, Any]) -> tuple[Network, list[warnings.WarningMessage]]:
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        network = Network.parse_model(document)
    return network, [
        held for held in caught if issubclass(held.category, UndeclaredComponentWarning)
    ]


def _build_pypsa_document(*extra: dict[str, object]) -> dict[str, Any]:
    network = Network(name="doc", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.add_component("Bus", "a")
    document = network.model_dump()
    document["components"].extend(extra)
    return document


@pytest.mark.parametrize("name", ["nosuch", "pypssa"])
def test_building_a_network_by_hand_on_an_unregistered_name_is_refused(
    unregister_framework: Unregister, name: str
) -> None:
    # Arrange
    unregister_framework(name)

    # Act
    with pytest.raises(UnknownFrameworkError, match=repr(name)):
        Network(name="n", framework=name)


def test_importing_a_network_object_by_an_unregistered_name_is_refused(
    unregister_framework: Unregister,
) -> None:
    # Arrange
    unregister_framework("nosuch")

    # Act
    with pytest.raises(UnknownFrameworkError, match="'nosuch'"):
        Network.import_network("nosuch", pypsa.Network())


def test_an_import_given_a_framework_instance_uses_it_as_given(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    monkeypatch.setattr(framework_registry, "_frameworks", {})
    source = pypsa.Network()
    source.add("Bus", "zone_1", v_nom=110.0)
    source.add("Bus", "zone_2", v_nom=110.0)
    path = tmp_path / "two_zone.nc"
    source.export_to_netcdf(str(path))

    # Act
    network = Network.load_network_file(tz_ps_pypsa.PyPSAFramework(), path)

    # Assert
    assert network.framework_name == "pypsa"
    assert isinstance(network.find_component("Bus", "zone_1"), Bus)
    with pytest.raises(UnknownFrameworkError, match="'pypsa'"):
        _ = network.framework
    network.add_component("Bus", "zone_9")
    assert type(network.find_component("Bus", "zone_9")) is ComponentModel


def test_a_document_on_an_unregistered_framework_loads_through_parse_model(
    register_stub_framework: RegisterStub, unregister_framework: Unregister
) -> None:
    # Arrange
    written = Network(name="doc", framework=register_stub_framework("acme-fw"))
    written.add_component("Bus", "zone_1", v_nom=110.0)
    document = written.model_dump()
    unregister_framework("acme-fw")

    # Act
    network = Network.parse_model(document)

    # Assert
    assert network.framework_name == "acme-fw"
    bus = network.find_component("Bus", "zone_1")
    assert type(bus) is ComponentModel
    assert bus.find_value("v_nom") == 110.0


def test_a_saved_network_on_an_unregistered_framework_loads_from_its_project(
    register_stub_framework: RegisterStub, unregister_framework: Unregister
) -> None:
    # Arrange
    project = Project.create("p")
    written = Network(name="legacy", framework=register_stub_framework("stub-fw"))
    written.project_name = "p"
    written.set_timesteps(_TIMESTEPS)
    written.add_component("Generator", "g", p_max_pu=[0.1, 0.2, 0.3])
    written.save(title="legacy")
    unregister_framework("stub-fw")

    # Act
    network = project.get_network("legacy")

    # Assert
    assert network.framework_name == "stub-fw"
    generator = network.find_component("Generator", "g")
    assert type(generator) is ComponentModel
    assert normalise_held_value(generator.find_value("p_max_pu")) == (0.1, 0.2, 0.3)


def test_setting_a_networks_framework_name_to_an_unregistered_name_is_refused(
    unregister_framework: Unregister,
) -> None:
    # Arrange
    network = Network(name="n", framework="pypsa")
    unregister_framework("nosuch")

    # Act
    with pytest.raises(UnknownFrameworkError, match="'nosuch'"):
        network.framework_name = "nosuch"

    # Assert
    assert network.framework_name == "pypsa"


def test_building_a_network_on_an_unregistered_framework_instance_is_refused(
    unregister_framework: Unregister,
) -> None:
    # Arrange
    unregister_framework("stub-fw")

    # Act
    with pytest.raises(UnknownFrameworkError, match="'stub-fw'"):
        Network(name="n", framework=StubFramework("stub-fw"))


def test_setting_a_networks_framework_to_an_unregistered_instance_is_refused(
    unregister_framework: Unregister,
) -> None:
    # Arrange
    unregister_framework("stub-fw")
    network = Network(name="n", framework="pypsa")

    # Act
    with pytest.raises(UnknownFrameworkError, match="'stub-fw'"):
        network.framework = StubFramework("stub-fw")


def test_a_framework_registered_as_unsupported_builds_and_saves_a_network(
    opted_in: str,
) -> None:
    # Arrange
    project = Project.create("p")
    network = Network(name="n", framework=opted_in)
    network.project_name = "p"

    # Act
    network.add_component("Generator", "g", p_nom=100.0)
    network.save(title="opted in")

    # Assert
    read = project.get_network("n")
    generator = read.find_component("Generator", "g")
    assert type(generator) is ComponentModel
    assert generator.find_value("p_nom") == 100.0
    assert read.framework_name == opted_in


def test_building_a_network_on_an_unregistered_name_names_the_opt_in(
    unregister_framework: Unregister,
) -> None:
    # Arrange
    unregister_framework(_UNSUPPORTED)

    # Act
    with pytest.raises(UnknownFrameworkError) as refused:
        Network(name="n", framework=_UNSUPPORTED)

    # Assert
    assert repr(_UNSUPPORTED) in str(refused.value)
    assert f"Framework.register_unsupported({_UNSUPPORTED!r})" in str(refused.value)


def test_a_network_on_an_unsupported_framework_holds_a_series_on_any_attribute(
    opted_in: str,
) -> None:
    # Arrange
    project = Project.create("p")
    network = Network(name="n", framework=opted_in)
    network.set_timesteps(_TIMESTEPS)

    # Act
    network.add_component("Generator", "g", p_max_pu=[0.5, 0.6, 0.7])
    network.get_component_handle("Generator", "g").set(marginal_cost=[10.0, 20.0, 30.0])
    network.project_name = "p"
    network.save(title="series")

    # Assert
    for held in (network, project.get_network("n")):
        generator = held.find_component("Generator", "g")
        assert generator is not None
        assert normalise_held_value(generator.find_value("p_max_pu")) == (0.5, 0.6, 0.7)
        assert normalise_held_value(generator.find_value("marginal_cost")) == (10.0, 20.0, 30.0)


def test_a_series_of_the_wrong_length_is_still_refused_on_an_unsupported_framework(
    opted_in: str,
) -> None:
    # Arrange
    network = Network(name="n", framework=opted_in)
    network.set_timesteps(_TIMESTEPS)

    # Act
    with pytest.raises(ValueCountError) as refused:
        network.add_component("Generator", "g", p_max_pu=[0.5, 0.6])

    # Assert
    message = str(refused.value)
    assert all(named in message for named in ("p_max_pu", "2", "3")), message


def test_registering_a_framework_as_unsupported_keeps_a_stored_networks_series_readable(
    register_stub_framework: RegisterStub,
    unregister_framework: Unregister,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    written = Network(name="doc", framework=register_stub_framework(_UNSUPPORTED))
    written.set_timesteps(_TIMESTEPS)
    written.add_component("Generator", "g", p_max_pu=[0.5, 0.6, 0.7])
    document = written.model_dump()
    unregister_framework(_UNSUPPORTED)
    monkeypatch.setattr(framework_registry, "_frameworks", dict(framework_registry._frameworks))
    with pytest.warns(UnsupportedFrameworkWarning, match=_UNSUPPORTED):
        Framework.register_unsupported(_UNSUPPORTED)

    # Act
    network = Network.parse_model(document)

    # Assert
    generator = network.find_component("Generator", "g")
    assert generator is not None
    assert normalise_held_value(generator.find_value("p_max_pu")) == (0.5, 0.6, 0.7)


def test_a_stored_pypsa_network_holding_an_undeclared_type_loads_it_as_generic() -> None:
    # Arrange
    document = _build_pypsa_document({"component_type": "DataCentre", "name": "dc", "bus": "a"})

    # Act
    network, warned = _parse_warning_on(document)

    # Assert
    assert len(warned) == 1, [str(held.message) for held in warned]
    assert "DataCentre" in str(warned[0].message)
    data_centre = network.find_component("DataCentre", "dc")
    assert type(data_centre) is ComponentModel
    assert data_centre.model_dump()["bus"] == "a"
    assert isinstance(network.find_component("Bus", "a"), Bus)


def test_a_stored_pypsa_component_holding_an_undeclared_attribute_loads_as_generic() -> None:
    # Arrange
    generator = {
        "component_type": "Generator",
        "name": "g",
        "bus": "a",
        "p_nom": 100.0,
        "my_field": 1.0,
    }

    # Act
    network, warned = _parse_warning_on(_build_pypsa_document(generator))

    # Assert
    assert len(warned) == 1, [str(held.message) for held in warned]
    for named in ("Generator", "g", "my_field"):
        assert named in str(warned[0].message)
    read = network.find_component("Generator", "g")
    assert type(read) is ComponentModel
    assert (read.find_value("p_nom"), read.find_value("my_field")) == (100.0, 1.0)


def test_a_network_with_an_undeclared_part_saves_and_reads_back_with_it() -> None:
    # Arrange
    project = Project.create("p")
    network, _ = _parse_warning_on(
        _build_pypsa_document(
            {"component_type": "DataCentre", "name": "dc", "bus": "a"},
            {"component_type": "Generator", "name": "g", "bus": "a", "my_field": 1.0},
        )
    )
    network.project_name = "p"

    # Act
    network.save(title="with undeclared parts")
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        read = project.get_network(network.name)

    # Assert
    data_centre = read.find_component("DataCentre", "dc")
    generator = read.find_component("Generator", "g")
    assert type(data_centre) is ComponentModel
    assert data_centre.model_dump()["bus"] == "a"
    assert type(generator) is ComponentModel
    assert generator.model_dump()["bus"] == "a"
    assert generator.find_value("my_field") == 1.0
    assert isinstance(read.find_component("Bus", "a"), Bus)
