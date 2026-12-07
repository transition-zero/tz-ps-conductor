"""The two indexes an edit run keeps: the components of a type by name, and the values its
edits set."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest

# Registers the framework the networks here name.
import tz_ps_pypsa  # noqa: F401
from tz_ps_models import (
    ComponentKey,
    NetworkKey,
    NetworkRecord,
    VersionId,
    VersionInfo,
)
from tz_ps_models.errors import UndeclaredComponentWarning
from tz_ps_models.network import NetworkDocument

from tz_ps_conductor.component_edits import (
    ComponentEdit,
    ComponentEditKind,
    _ComponentsByName,
    _ValueSet,
    _ValuesSetByComponent,
    run_component_edits,
)
from tz_ps_conductor.errors import ComponentNotFoundError
from tz_ps_conductor.network import Network
from tz_ps_conductor.network_without_series_values import NetworkWithoutSeriesValues


def _build_value_set(component_name: str, attribute: str) -> _ValueSet:
    return _ValueSet(0, "Generator", component_name, component_name, attribute)


def test_a_component_answers_the_values_its_own_edits_set() -> None:
    # Arrange
    gas, wind = _build_value_set("gas", "p_nom"), _build_value_set("wind", "p_nom")
    held = _ValuesSetByComponent()
    held.append_every_value_set([gas, wind])

    # Act, Assert
    assert held.list_values_set_of("Generator", "gas") == [gas]


def test_a_rename_moves_the_values_set_to_the_new_name() -> None:
    # Arrange
    gas = _build_value_set("gas", "p_nom")
    held = _ValuesSetByComponent()
    held.append_every_value_set([gas])

    # Act
    held.set_the_component_name("Generator", "gas", "gas_2")

    # Assert
    assert held.list_values_set_of("Generator", "gas") == []
    assert held.list_values_set_of("Generator", "gas_2") == [gas]
    assert gas.component_name == "gas_2"


def test_a_delete_leaves_the_values_set_in_the_order_they_were_set() -> None:
    """A refusal is reported against the edit that set the value, so a deleted component's
    entries stay in the order, naming no component."""
    # Arrange
    gas, wind = _build_value_set("gas", "p_nom"), _build_value_set("wind", "p_nom")
    held = _ValuesSetByComponent()
    held.append_every_value_set([gas, wind])

    # Act
    held.set_the_component_name("Generator", "gas", None)

    # Assert
    assert held.list_values_set_of("Generator", "gas") == []
    assert held.list_every_value_set() == [gas, wind]
    assert gas.component_name is None


def _build_network_of_two_casings() -> Network:
    """A stored network holding one name under two casings of one type. A load is lenient,
    so the odd casing arrives as a generic component the listing of either casing answers.
    """
    document = {
        "name": "two_casings",
        "framework_name": "pypsa",
        "components": [
            {"name": "same", "component_type": "Bus", "v_nom": 1.0},
            {"name": "same", "component_type": "bus", "v_nom": 2.0},
            {"name": "other", "component_type": "Bus", "v_nom": 3.0},
        ],
    }
    with pytest.warns(UndeclaredComponentWarning):
        return Network.parse_model(document)


def _count_the_listings(network: Network) -> list[str]:
    """Each type the index asks the network to list, which is what costs the square of the
    batch size when it is one for each edit."""
    listed: list[str] = []
    original = network.list_components

    def record(component_type: Any) -> Any:
        listed.append(str(component_type))
        return original(component_type)

    network.list_components = record  # type: ignore[method-assign]
    return listed


def test_a_run_of_edits_lists_a_type_once() -> None:
    # Arrange
    network = _build_network_of_two_casings()
    listed = _count_the_listings(network)
    names = _ComponentsByName(network)

    # Act
    for _ in range(4):
        names.get_component("Bus", "other")

    # Assert
    assert listed == ["Bus"]


def test_a_create_leaves_the_rest_of_the_index_standing() -> None:
    """A create would otherwise clear the index, so a batch of creates and updates lists a
    type for each edit again."""
    # Arrange
    network = _build_network_of_two_casings()
    names = _ComponentsByName(network)
    names.get_component("Bus", "other")
    listed = _count_the_listings(network)

    # Act
    network.add_component("Bus", "new", v_nom=4.0)
    names.add_the_name(ComponentKey(name="new", component_type="Bus"))

    # Assert
    assert names.get_component("Bus", "new").name == "new"
    assert names.get_component("Bus", "other").name == "other"
    assert listed == []


def test_a_delete_leaves_the_name_answering_the_component_the_network_still_holds() -> None:
    """The index holds every key the listing held under the name, so a delete falls through
    to the next one, as a scan of a fresh listing would."""
    # Arrange
    network = _build_network_of_two_casings()
    names = _ComponentsByName(network)
    assert names.get_component("Bus", "same").model_dump()["v_nom"] == 1.0

    # Act
    network.remove_component("Bus", "same")

    # Assert
    assert names.get_component("Bus", "same").model_dump()["v_nom"] == 2.0


def test_a_name_no_component_is_left_under_is_refused() -> None:
    # Arrange
    network = _build_network_of_two_casings()
    names = _ComponentsByName(network)
    names.get_component("Bus", "other")

    # Act
    network.remove_component("Bus", "other")

    # Assert
    with pytest.raises(ComponentNotFoundError):
        names.get_component("Bus", "other")


def test_a_rename_moves_the_key_and_reads_no_listing() -> None:
    """One key under the name it held and none under the name it takes, so the index says
    where the renamed component falls and a batch of renames lists its type once."""
    # Arrange
    network = _build_network_of_two_casings()
    names = _ComponentsByName(network)
    names.get_component("Bus", "other")
    listed = _count_the_listings(network)

    # Act
    network.update_component_name("Bus", "other", "renamed")
    names.set_the_component_name("Bus", "other", "renamed")

    # Assert
    assert names.get_component("Bus", "renamed").model_dump()["v_nom"] == 3.0
    assert listed == []


def test_a_rename_of_a_shared_name_reads_the_type_again() -> None:
    """Two components of one type hold the name, so the index cannot say which of them the
    rename moved, and it reads the type again rather than answer the other one."""
    # Arrange
    network = _build_network_of_two_casings()
    names = _ComponentsByName(network)
    assert names.get_component("Bus", "same").model_dump()["v_nom"] == 1.0

    # Act
    network.update_component_name("Bus", "same", "renamed")
    names.set_the_component_name("Bus", "same", "renamed")

    # Assert
    assert names.get_component("Bus", "renamed").model_dump()["v_nom"] == 1.0
    assert names.get_component("Bus", "same").model_dump()["v_nom"] == 2.0


def test_a_rename_onto_a_name_another_casing_holds_answers_what_a_listing_answers() -> None:
    """Another casing of the type holds the name the rename takes, so the index cannot say
    which of the two a listing would answer first, and it reads the type again. A listing
    answers the component that held the name, not the renamed one."""
    # Arrange
    network = _build_network_of_two_casings()
    names = _ComponentsByName(network)
    names.get_component("Bus", "other")
    network.remove_component("Bus", "same")

    # Act
    network.update_component_name("Bus", "other", "same")
    names.set_the_component_name("Bus", "other", "same")

    # Assert
    assert names.get_component("Bus", "same").model_dump()["v_nom"] == 2.0
    assert [component.model_dump()["v_nom"] for component in network.list_components("Bus")] == [
        2.0,
        3.0,
    ]


def test_a_run_of_renames_lists_a_type_once() -> None:
    # Arrange
    network = _build_run_network()
    network.add_component("Bus", "a", v_nom=1.0)
    network.add_component("Bus", "b", v_nom=2.0)
    listed: list[str] = []
    original = network.list_components

    def record(component_type: Any) -> Any:
        listed.append(str(component_type))
        return original(component_type)

    network.list_components = record  # type: ignore[method-assign]

    # Act
    run_component_edits(
        network,
        [
            ComponentEdit(
                kind=ComponentEditKind.UPDATE, component_type="Bus", name="a", new_name="a2"
            ),
            ComponentEdit(
                kind=ComponentEditKind.UPDATE, component_type="Bus", name="b", new_name="b2"
            ),
        ],
    )

    # Assert
    assert listed.count("Bus") == 1
    assert {component.name for component in network.components} >= {"a2", "b2"}


def _build_run_network() -> NetworkWithoutSeriesValues:
    """A network an edit run takes, holding one name under two casings of one type."""
    version = VersionInfo(
        version_id=VersionId("0" * 32),
        version_number=1,
        created_at=datetime.now(UTC),
        title="two casings",
    )
    record = NetworkRecord(
        key=NetworkKey(project="acme", name="two_casings"),
        framework_name="pypsa",
        created_at=datetime.now(UTC),
        metadata={},
        version=version,
    )
    document = {
        "name": "two_casings",
        "framework_name": "pypsa",
        "components": [
            {"name": "same", "component_type": "Bus", "v_nom": 1.0},
            {"name": "same", "component_type": "bus", "v_nom": 2.0},
        ],
    }
    with pytest.warns(UndeclaredComponentWarning):
        return NetworkWithoutSeriesValues.build_from_document(NetworkDocument(record, document, ()))


def test_an_edit_after_a_delete_and_a_create_reads_the_component_a_listing_answers() -> None:
    """A delete takes its key out of the index, so the name answers the component that
    stayed, which a fresh listing answers before the created one."""
    # Arrange
    network = _build_run_network()
    edits = [
        ComponentEdit(kind=ComponentEditKind.DELETE, component_type="Bus", name="same"),
        ComponentEdit(
            kind=ComponentEditKind.CREATE,
            component_type="Bus",
            name="same",
            attributes={"v_nom": 9.0},
        ),
        ComponentEdit(
            kind=ComponentEditKind.UPDATE,
            component_type="Bus",
            name="same",
            attributes={"v_nom": 7.0},
        ),
    ]

    # Act
    run_component_edits(network, edits)

    # Assert
    held = {
        (component.component_type, component.name): component.model_dump()["v_nom"]
        for component in network.components
    }
    assert held == {("bus", "same"): 7.0, ("Bus", "same"): 9.0}
