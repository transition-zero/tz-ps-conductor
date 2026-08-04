"""Tests for the PyPSA-bound typed network facade."""

from __future__ import annotations

import pytest
from tz_ps_models import ComponentModel, ComponentModelType, NetworkModel, require_instance
from tz_ps_models.errors import ComponentTypeMismatchError
from tz_ps_pypsa import FRAMEWORK_NAME, PyPSANetwork
from tz_ps_pypsa.models import Bus, Line


class _FakeNetwork:
    """Stands in for tz_ps_composer.Network, which this package must not import.

    Fully annotated on purpose: an untyped fake would satisfy the protocol
    vacuously and prove nothing.
    """

    def __init__(self) -> None:
        self._model = NetworkModel(name="n", framework_name=FRAMEWORK_NAME)

    def attach(self, component: ComponentModel) -> None:
        self._model.add_or_replace(component)

    def get(
        self, component_class: type[ComponentModelType], name: str, /
    ) -> ComponentModelType | None:
        return self._model.get(component_class, name)

    def of_type(self, component_class: type[ComponentModelType], /) -> list[ComponentModelType]:
        return self._model.of_type(component_class)

    def add_component(self, component: ComponentModelType) -> ComponentModelType:
        self._model.add_or_replace(component)
        return component

    def remove_component(self, component: ComponentModelType) -> ComponentModelType:
        removed = self._model.remove_if_present(component.component_key)
        assert removed is not None
        return require_instance(removed, type(component))

    def add_or_replace_component(self, component: ComponentModel) -> ComponentModel | None:
        return self._model.add_or_replace(component)


@pytest.fixture
def network() -> PyPSANetwork:
    typed = PyPSANetwork(_FakeNetwork())
    typed.add_component(Bus(name="zone_1", v_nom=380))
    typed.add_component(Bus(name="zone_2"))
    typed.add_component(Line(name="line_1", bus0="zone_1", bus1="zone_2"))
    return typed


class TestPyPSANetwork:
    def test_get_returns_the_typed_component(self, network: PyPSANetwork) -> None:
        bus = network.get(Bus, "zone_1")
        assert bus is not None
        assert bus.v_nom == 380

    def test_get_returns_none_when_absent(self, network: PyPSANetwork) -> None:
        assert network.get(Bus, "nope") is None

    def test_of_type_returns_only_that_class(self, network: PyPSANetwork) -> None:
        assert [bus.name for bus in network.of_type(Bus)] == ["zone_1", "zone_2"]

    def test_add_component_returns_what_it_was_given(self, network: PyPSANetwork) -> None:
        line = Line(name="line_2", bus0="zone_1", bus1="zone_2")
        assert network.add_component(line) is line

    def test_remove_component_returns_the_stored_component(self, network: PyPSANetwork) -> None:
        stored = network.get(Bus, "zone_1")
        assert stored is not None
        assert network.remove_component(stored) is stored

    def test_add_or_replace_component_returns_the_displaced_component(
        self, network: PyPSANetwork
    ) -> None:
        displaced = network.add_or_replace_component(Bus(name="zone_1", v_nom=400))
        assert isinstance(displaced, Bus)
        assert displaced.v_nom == 380

    def test_mismatch_from_the_wrapped_network_propagates(self) -> None:
        inner = _FakeNetwork()
        inner.attach(ComponentModel(name="zone_1", component_type="Bus"))
        with pytest.raises(ComponentTypeMismatchError, match="zone_1"):
            PyPSANetwork(inner).get(Bus, "zone_1")
