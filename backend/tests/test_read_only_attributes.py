from __future__ import annotations

import pytest
import tz_ps_sienna  # noqa: F401  (registers the framework, as discovery would)
from tz_ps_models.errors import ValueShapeError

from tz_ps_composer import InvalidComponentAttributesError, Network


def _network() -> Network:
    network = Network("read-only", "Sienna")
    network.add_component("ACBus", "north", number=1)
    return network


def test_an_add_that_sets_a_read_only_attribute_is_refused() -> None:
    # Arrange
    network = _network()

    # Act
    with pytest.raises(InvalidComponentAttributesError) as refused:
        network.add_component("ACBus", "south", number=2, id=99)

    # Assert
    assert [(f.attribute, f.message) for f in refused.value.failures] == [("id", "is read-only")]
    assert network.find_component("ACBus", "south") is None


def test_a_handle_clear_of_a_read_only_attribute_is_refused() -> None:
    # Arrange
    network = _network()
    handle = network.get_component_handle("ACBus", "north")

    # Act
    with pytest.raises(ValueShapeError) as refused:
        handle.clear("id")

    # Assert
    assert [(f.attribute, f.message) for f in refused.value.failures] == [("id", "is read-only")]
    assert handle.component.metadata["id"] == 1
