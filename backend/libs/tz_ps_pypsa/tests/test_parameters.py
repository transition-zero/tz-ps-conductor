"""Tests for PyPSAFramework.parameters_by_type."""

from __future__ import annotations

import pandas as pd
import pytest
from tz_ps_models.component import ComponentModel, ComponentType
from tz_ps_models.network import NetworkModel
from tz_ps_models.parameter import ValueType
from tz_ps_pypsa import FRAMEWORK_NAME, PyPSAFramework
from tz_ps_pypsa.models import Bus, Generator, Line
from tz_ps_pypsa.parameters import (
    _model_class_for,
    _value_type_for,
    parameters_for_component_type,
)


def test_returns_the_component_types_generated_parameter_types() -> None:
    # parameters_by_type prefers the ParameterTypes projected onto the
    # ComponentType at codegen - they know series-capability and include solver
    # outputs - rather than re-deriving a capability-blind set from model fields.
    fw = PyPSAFramework()
    component_type = fw.require_component_type("Generator")
    result = fw.parameters_by_type(component_type)
    assert [p.name for p in result] == [pt.name for pt in component_type.parameter_types]


@pytest.mark.parametrize(
    ("model_cls", "type_name"),
    [(Bus, "Bus"), (Generator, "Generator"), (Line, "Line")],
)
def test_input_parameters_are_exactly_the_non_identity_model_fields(
    model_cls: type[ComponentModel], type_name: str
) -> None:
    # The projection adds solver outputs, so the full set is a superset of the
    # model fields - but its *input* half must match the model's fields exactly,
    # catching a phantom or misnamed input parameter that a subset check misses.
    fw = PyPSAFramework()
    result = fw.parameters_by_type(fw.require_component_type(type_name))
    input_names = {p.name for p in result if not p.is_output_field}
    assert input_names == set(model_cls.model_fields) - {"name", "component_type"}


def test_includes_solver_outputs_flagged_as_output() -> None:
    # a generator's dispatched power `p` is a solver output, not a model input:
    # absent from the model fields, but present in the projection and flagged.
    fw = PyPSAFramework()
    by_name = {p.name: p for p in fw.parameters_by_type(fw.require_component_type("Generator"))}
    assert "p" not in Generator.model_fields
    assert by_name["p"].is_output_field is True


def test_input_fields_are_flagged_as_input() -> None:
    fw = PyPSAFramework()
    by_name = {p.name: p for p in fw.parameters_by_type(fw.require_component_type("Generator"))}
    # p_max_pu is a time-varying input: not an output, and series-capable.
    assert by_name["p_max_pu"].is_output_field is False
    assert by_name["p_max_pu"].supports_series is True


def test_every_parameter_is_scoped_to_pypsa() -> None:
    fw = PyPSAFramework()
    result = fw.parameters_by_type(fw.require_component_type("Generator"))
    assert all(p.framework_name == FRAMEWORK_NAME for p in result)


def test_falls_back_to_field_reflection_when_no_generated_parameter_types() -> None:
    # a ComponentType carrying no generated parameter_types (a framework without
    # codegen) still yields one ParameterType per non-identity model field,
    # derived by reflection, with capability unknown (defaults False).
    bare = ComponentType(name="Bus", framework_name=FRAMEWORK_NAME, list_name="buses")
    assert bare.parameter_types == ()
    result = parameters_for_component_type(bare)
    assert {p.name for p in result} == set(Bus.model_fields) - {"name", "component_type"}
    assert all(p.is_output_field is False for p in result)


def test_reflection_rejects_a_component_type_from_another_framework() -> None:
    # the helper guards its own framework, independent of the
    # PyPSAFramework.parameters_by_type wrapper that also checks ownership.
    foreign = ComponentType(name="Bus", framework_name="pandapower", list_name="buses")
    with pytest.raises(ValueError, match=f"Invalid component type for {FRAMEWORK_NAME} framework"):
        parameters_for_component_type(foreign)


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


def test_parameters_by_type_string_lookup_is_case_insensitive() -> None:
    fw = PyPSAFramework()
    by_type = fw.parameters_by_type(fw.require_component_type("Bus"))
    by_name = fw.parameters_by_type("  BUS  ")
    assert {p.name for p in by_name} == {p.name for p in by_type}


def test_value_type_for_rejects_unmappable_annotation() -> None:
    with pytest.raises(ValueError, match="Cannot map annotation"):
        _value_type_for(dict)


def test_model_class_for_rejects_a_component_type_with_no_generated_model() -> None:
    missing = ComponentType(name="NoSuchComponent", framework_name=FRAMEWORK_NAME, list_name="x")
    with pytest.raises(ValueError, match="No generated model for component type"):
        _model_class_for(missing)


def test_pypsa_import_validates_under_the_length_rule() -> None:
    """A PyPSA import produces series aligned to its snapshots, so it stays valid."""
    pypsa = pytest.importorskip("pypsa")
    source = pypsa.Network()
    source.set_snapshots(pd.date_range("2024-01-01", periods=3, freq="h"))
    source.add("Bus", "b")
    source.add("Generator", "solar", bus="b", p_max_pu=[0.1, 0.5, 0.9])

    network = PyPSAFramework().import_network(source)

    restored = NetworkModel.model_validate(network.model_dump())
    assert len(restored.timesteps) == 3
    assert all(len(p.values) == 3 for p in restored.parameters)


def test_series_wire_body_unchanged_by_kinds() -> None:
    """A series parameter serialises exactly as it did before kinds existed."""
    pypsa = pytest.importorskip("pypsa")
    source = pypsa.Network()
    source.set_snapshots(pd.date_range("2024-01-01", periods=3, freq="h"))
    source.add("Bus", "b")
    source.add("Generator", "solar", bus="b", p_max_pu=[0.1, 0.5, 0.9])

    network = PyPSAFramework().import_network(source)

    body = network.model_dump()["parameters"][0]
    assert "value_kind" not in body
    assert list(body.keys()) == ["component_type", "component_name", "attribute", "values"]


def test_pypsa_import_creates_no_model_component() -> None:
    """A PyPSA network has no ownerless data, so it gains no model-level component."""
    pypsa = pytest.importorskip("pypsa")
    source = pypsa.Network()
    source.set_snapshots(pd.date_range("2024-01-01", periods=3, freq="h"))
    source.add("Bus", "b")
    source.add("Generator", "solar", bus="b", p_max_pu=[0.1, 0.5, 0.9])

    network = PyPSAFramework().import_network(source)

    assert [c.component_type for c in network.components if c.component_type == "model"] == []
