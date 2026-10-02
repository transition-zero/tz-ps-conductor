"""The generated component types say which attributes name another component."""

from __future__ import annotations

import pytest
from tz_ps_models import ComponentType, ExpandedReference
from tz_ps_pypsa.models import component_types


def _type(name: str) -> ComponentType:
    return next(component_type for component_type in component_types if component_type.name == name)


class TestADeclaredReference:
    def test_a_bus_attribute_names_a_bus(self) -> None:
        assert _type("Generator").find_referenced_type("bus") == "Bus"
        assert _type("Line").find_referenced_type("bus0") == "Bus"
        assert _type("Line").find_referenced_type("bus1") == "Bus"

    @pytest.mark.parametrize("attribute", ["carrier", "type", "p_nom", "nosuch"])
    def test_any_other_attribute_names_nothing(self, attribute: str) -> None:
        assert _type("Generator").find_referenced_type(attribute) is None

    def test_a_type_with_no_bus_attribute_names_nothing(self) -> None:
        assert _type("Carrier").find_referenced_type("bus") is None


class TestAnExpandedReference:
    @pytest.mark.parametrize("attribute", ["bus2", "bus3", "bus9", "bus10", "bus100"])
    def test_an_expanded_bus_port_names_a_bus(self, attribute: str) -> None:
        assert _type("Link").find_referenced_type(attribute) == "Bus"
        assert _type("Process").find_referenced_type(attribute) == "Bus"

    @pytest.mark.parametrize("attribute", ["bus02", "bus1x", "busx", "efficiency2", "delay2"])
    def test_another_expanded_family_or_spelling_names_nothing(self, attribute: str) -> None:
        assert _type("Link").find_referenced_type(attribute) is None

    def test_a_single_port_type_declares_no_expanded_reference(self) -> None:
        assert _type("Generator").expanded_reference is None
        assert _type("Generator").find_referenced_type("bus2") is None

    def test_a_multi_port_type_declares_the_pattern_and_its_target(self) -> None:
        link = _type("Link")

        assert link.expanded_reference == ExpandedReference(
            pattern=r"^bus(?:[2-9]|[1-9]\d+)$", referenced_type="Bus"
        )
