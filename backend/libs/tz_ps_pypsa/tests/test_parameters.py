"""Tests for PyPSAFramework.parameters_by_type."""

from __future__ import annotations

import pytest
from tz_ps_models.component import ComponentModel, ComponentType
from tz_ps_models.parameter import ValueType
from tz_ps_pypsa import FRAMEWORK_NAME, PyPSAFramework
from tz_ps_pypsa.models import Bus, Generator, Line
from tz_ps_pypsa.parameters import _model_class_for, _value_type_for


@pytest.mark.parametrize(
    ("model_cls", "type_name"),
    [(Bus, "Bus"), (Generator, "Generator"), (Line, "Line")],
)
def test_returns_one_parameter_per_non_identity_field(
    model_cls: type[ComponentModel], type_name: str
) -> None:
    fw = PyPSAFramework()
    result = fw.parameters_by_type(fw.require_component_type(type_name))
    expected_names = set(model_cls.model_fields) - {"name", "component_type"}
    assert {p.name for p in result} == expected_names


def test_every_parameter_is_scoped_to_pypsa_and_marked_input() -> None:
    fw = PyPSAFramework()
    result = fw.parameters_by_type(fw.require_component_type("Bus"))
    assert all(p.framework_name == FRAMEWORK_NAME for p in result)
    assert all(p.is_output_field is False for p in result)


def test_value_type_mapping_for_known_fields() -> None:
    fw = PyPSAFramework()
    bus_by_name = {p.name: p for p in fw.parameters_by_type(fw.require_component_type("Bus"))}
    generator_by_name = {
        p.name: p for p in fw.parameters_by_type(fw.require_component_type("Generator"))
    }

    assert bus_by_name["v_nom"].value_type == ValueType.FLOAT
    assert bus_by_name["carrier"].value_type == ValueType.STRING
    assert bus_by_name["v_mag_pu_max"].value_type == ValueType.FLOAT  # ExtendedFloat
    assert generator_by_name["p_nom_extendable"].value_type == ValueType.BOOL
    assert generator_by_name["build_year"].value_type == ValueType.INT


def test_display_name_is_humanized() -> None:
    fw = PyPSAFramework()
    bus_by_name = {p.name: p for p in fw.parameters_by_type(fw.require_component_type("Bus"))}
    assert bus_by_name["v_nom"].display_name == "V Nom"
    assert bus_by_name["v_mag_pu_max"].display_name == "V Mag Pu Max"


def test_description_carries_through_from_the_model_field() -> None:
    fw = PyPSAFramework()
    bus_by_name = {p.name: p for p in fw.parameters_by_type(fw.require_component_type("Bus"))}
    assert bus_by_name["v_nom"].description == "Nominal voltage [kV]"


def test_rejects_component_type_from_another_framework() -> None:
    fw = PyPSAFramework()
    foreign = ComponentType(name="Bus", framework_name="pandapower", list_name="buses")
    with pytest.raises(ValueError, match=f"Invalid component type for {FRAMEWORK_NAME} framework"):
        fw.parameters_by_type(foreign)


def test_parameters_by_type_name_is_case_insensitive() -> None:
    fw = PyPSAFramework()
    by_type = fw.parameters_by_type(fw.require_component_type("Bus"))
    by_name = fw.parameters_by_type_name("  BUS  ")
    assert {p.name for p in by_name} == {p.name for p in by_type}


def test_value_type_for_rejects_unmappable_annotation() -> None:
    with pytest.raises(ValueError, match="Cannot map annotation"):
        _value_type_for(dict)


def test_model_class_for_rejects_a_component_type_with_no_generated_model() -> None:
    missing = ComponentType(name="NoSuchComponent", framework_name=FRAMEWORK_NAME, list_name="x")
    with pytest.raises(ValueError, match="No generated model for component type"):
        _model_class_for(missing)
