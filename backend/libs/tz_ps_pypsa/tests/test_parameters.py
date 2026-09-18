"""Tests for PyPSAFramework.list_parameter_types."""

from __future__ import annotations

from typing import Any, cast

import pytest
from tz_ps_models.component import ComponentModel, ComponentType
from tz_ps_models.parameter import SeriesSupport, ValueType
from tz_ps_pypsa import FRAMEWORK_NAME, PyPSAFramework
from tz_ps_pypsa.models import Bus, Generator, Line
from tz_ps_pypsa.parameters import (
    _model_class_for,
    _value_type_for,
    parameters_for_component_type,
)


def test_returns_the_component_types_generated_parameter_types() -> None:
    # list_parameter_types prefers the ParameterTypes projected onto the
    # ComponentType at codegen - they know series-capability and include solver
    # outputs - rather than re-deriving a capability-blind set from model fields.
    fw = PyPSAFramework()
    component_type = fw.require_component_type("Generator")
    result = fw.list_parameter_types(component_type)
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
    result = fw.list_parameter_types(fw.require_component_type(type_name))
    input_names = {p.name for p in result if not p.is_output_field}
    assert input_names == set(model_cls.model_fields) - {"name", "component_type", "unmapped"}


def test_includes_solver_outputs_flagged_as_output() -> None:
    # a generator's dispatched power `p` is a solver output, not a model input:
    # absent from the model fields, but present in the projection and flagged.
    fw = PyPSAFramework()
    by_name = {p.name: p for p in fw.list_parameter_types(fw.require_component_type("Generator"))}
    assert "p" not in Generator.model_fields
    assert by_name["p"].is_output_field is True


def test_input_fields_are_flagged_as_input() -> None:
    fw = PyPSAFramework()
    by_name = {p.name: p for p in fw.list_parameter_types(fw.require_component_type("Generator"))}
    # p_max_pu is a time-varying input: not an output, and series-capable.
    assert by_name["p_max_pu"].is_output_field is False
    assert by_name["p_max_pu"].series_support is SeriesSupport.OPTIONAL


def test_every_parameter_is_scoped_to_pypsa() -> None:
    fw = PyPSAFramework()
    result = fw.list_parameter_types(fw.require_component_type("Generator"))
    assert all(p.framework_name == FRAMEWORK_NAME for p in result)


def test_falls_back_to_field_reflection_when_no_generated_parameter_types() -> None:
    # a ComponentType carrying no generated parameter_types (a framework without
    # codegen) still yields one ParameterType per non-identity model field,
    # derived by reflection, with capability unknown (defaults False).
    bare = ComponentType(name="Bus", framework_name=FRAMEWORK_NAME, list_name="buses")
    assert bare.parameter_types == ()
    result = parameters_for_component_type(bare)
    assert {p.name for p in result} == set(Bus.model_fields) - {
        "name",
        "component_type",
        "unmapped",
    }
    assert all(p.is_output_field is False for p in result)


def test_reflection_rejects_a_component_type_from_another_framework() -> None:
    # the helper guards its own framework, independent of the
    # PyPSAFramework.list_parameter_types wrapper that also checks ownership.
    foreign = ComponentType(name="Bus", framework_name="pandapower", list_name="buses")
    with pytest.raises(ValueError, match=f"Invalid component type for {FRAMEWORK_NAME} framework"):
        parameters_for_component_type(foreign)


def test_value_type_mapping_for_known_fields() -> None:
    fw = PyPSAFramework()
    bus_by_name = {p.name: p for p in fw.list_parameter_types(fw.require_component_type("Bus"))}
    generator_by_name = {
        p.name: p for p in fw.list_parameter_types(fw.require_component_type("Generator"))
    }

    assert bus_by_name["v_nom"].value_type == ValueType.FLOAT
    assert bus_by_name["carrier"].value_type == ValueType.STRING
    assert bus_by_name["v_mag_pu_max"].value_type == ValueType.FLOAT  # ExtendedFloat
    assert generator_by_name["p_nom_extendable"].value_type == ValueType.BOOL
    assert generator_by_name["build_year"].value_type == ValueType.INT


def test_display_name_is_humanized() -> None:
    fw = PyPSAFramework()
    bus_by_name = {p.name: p for p in fw.list_parameter_types(fw.require_component_type("Bus"))}
    assert bus_by_name["v_nom"].display_name == "V Nom"
    assert bus_by_name["v_mag_pu_max"].display_name == "V Mag Pu Max"


def test_description_carries_through_from_the_model_field() -> None:
    fw = PyPSAFramework()
    bus_by_name = {p.name: p for p in fw.list_parameter_types(fw.require_component_type("Bus"))}
    assert bus_by_name["v_nom"].description == "Nominal voltage [kV]"


def test_rejects_component_type_from_another_framework() -> None:
    fw = PyPSAFramework()
    foreign = ComponentType(name="Bus", framework_name="pandapower", list_name="buses")
    with pytest.raises(ValueError, match=f"Invalid component type for {FRAMEWORK_NAME} framework"):
        fw.list_parameter_types(foreign)


def test_list_parameter_types_string_lookup_is_case_insensitive() -> None:
    fw = PyPSAFramework()
    by_type = fw.list_parameter_types(fw.require_component_type("Bus"))
    by_name = fw.list_parameter_types("  BUS  ")
    assert {p.name for p in by_name} == {p.name for p in by_type}


def test_value_type_for_rejects_unmappable_annotation() -> None:
    with pytest.raises(ValueError, match="Cannot map annotation"):
        _value_type_for(dict)


def test_model_class_for_rejects_a_component_type_with_no_generated_model() -> None:
    missing = ComponentType(name="NoSuchComponent", framework_name=FRAMEWORK_NAME, list_name="x")
    with pytest.raises(ValueError, match="No generated model for component type"):
        _model_class_for(missing)


def test_pypsa_capability_still_comes_from_its_generated_registry() -> None:
    # A guard: a framework may instead declare capability from its own registry and
    # hand it to set_parameter. PyPSA must keep getting it from its generated
    # component classes, with no framework registered and nothing handed in.
    from tz_ps_models.framework import get_series_fields
    from tz_ps_pypsa.models import Generator

    generator = Generator(name="g1", bus="b1")
    capable = get_series_fields(generator, "pypsa")

    assert capable == Generator.series_fields
    assert "p_max_pu" in capable


def test_a_rejected_series_does_not_change_what_removal_reverts_to() -> None:
    # The scalar behind a series is recorded as part of the write. A write that
    # pydantic rejects must not record anything, or a later removal reverts to a
    # value the caller replaced long ago.
    from pydantic import ValidationError
    from tz_ps_pypsa.models import Generator

    generator = Generator(name="g1", bus="b1", p_max_pu=0.5)
    with pytest.raises(ValidationError):
        # cast: the annotation forbids this, which is the point - the write has
        # to fail, and wire data is not type-checked on the way in.
        generator.p_max_pu = cast(Any, ["not-a-number"])

    generator.p_max_pu = 0.7
    generator.p_max_pu = [1.0, 2.0, 3.0]
    generator.remove_series("p_max_pu")

    assert generator.find_value("p_max_pu") == 0.7


def test_a_declared_field_counts_as_a_spelling_already_held() -> None:
    from tz_ps_models.errors import AttributeCollisionError
    from tz_ps_models.parameter import Parameter
    from tz_ps_pypsa.models import Generator

    generator = Generator(name="g1", bus="b1", p_max_pu=0.5)

    # p_max_pu is a declared field holding a scalar, so it is held even though
    # nothing has attached a series to it.
    with pytest.raises(AttributeCollisionError, match="p_max_pu"):
        generator.set_parameter(
            Parameter(attribute="P_max_pu", values=(0.1, 0.2)), check_capability=False
        )


class TestDeclaredValueKinds:
    """`find_declared_kind` reports what a framework says an attribute's kind is,
    and `NetworkModel.validate_values` refuses a parameter that contradicts it.

    PyPSA declares three classes, not two: an attribute is static, must vary, or may
    be either. The third is the common case for an input, and the framework has no
    opinion to contradict there.
    """

    def test_an_attribute_pypsa_calls_static_or_series_gets_no_declared_kind(self) -> None:
        from tz_ps_models.framework import find_declared_kind

        assert find_declared_kind("Generator", "p_max_pu", FRAMEWORK_NAME) is None

    def test_a_static_attribute_is_declared_constant(self) -> None:
        from tz_ps_models.framework import find_declared_kind
        from tz_ps_models.parameter import ValueKind

        assert find_declared_kind("Generator", "p_nom", FRAMEWORK_NAME) is ValueKind.CONSTANT

    def test_a_series_only_output_is_declared_series(self) -> None:
        from tz_ps_models.framework import find_declared_kind
        from tz_ps_models.parameter import ValueKind

        assert find_declared_kind("Bus", "p", FRAMEWORK_NAME) is ValueKind.SERIES

    def test_a_series_on_a_static_attribute_is_refused_on_restore(self) -> None:
        """The restore path lowers the capability check, so this is the only guard.

        `add_serialized_parameter` calls `set_parameter(check_capability=False)`, trusting the
        validation done when the parameter was written.
        """
        from tz_ps_models import NetworkModel
        from tz_ps_models.errors import ValueKindError

        wire = {
            "name": "n",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": ["a", "b"],
            "components": [
                {"component_type": "Bus", "name": "z"},
                {"component_type": "Generator", "name": "wind", "bus": "z"},
            ],
            "parameters": [
                {
                    "component_type": "Generator",
                    "component_name": "wind",
                    "attribute": "p_nom",
                    "values": [1.0, 2.0],
                }
            ],
        }

        with pytest.raises(ValueKindError, match="p_nom"):
            NetworkModel.model_validate(wire).validate_values()

    def test_a_constant_on_a_series_only_output_is_refused_on_restore(self) -> None:
        # A constant is not a series, so excluding outputs from the series-capable
        # set does not stand between a caller and this payload. Only the declared
        # kind refuses it.
        from tz_ps_models import NetworkModel
        from tz_ps_models.errors import ValueKindError

        wire = {
            "name": "n",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": ["a", "b"],
            # Solved, because a never-run document loses every output on the read.
            "status": "succeeded",
            "components": [{"component_type": "Bus", "name": "z"}],
            "parameters": [
                {
                    "component_type": "Bus",
                    "component_name": "z",
                    "attribute": "p",
                    "value_kind": "constant",
                    "values": [1.0],
                }
            ],
        }

        with pytest.raises(ValueKindError, match="'p'"):
            NetworkModel.model_validate(wire).validate_values()

    def test_a_static_value_is_accepted_where_pypsa_permits_either(self) -> None:
        # A single static `p_max_pu` is ordinary PyPSA. Declaring the attribute a
        # series refused it.
        from tz_ps_models import ComponentKey, NetworkModel
        from tz_ps_models.parameter import Parameter, ValueKind

        network = NetworkModel(name="n", framework_name=FRAMEWORK_NAME, timesteps=("a", "b", "c"))
        network.set_components(
            [
                Bus(name="z", component_type="Bus"),
                Generator(name="wind", component_type="Generator", bus="z"),
            ]
        )
        component = network.find_component(ComponentKey(component_type="Generator", name="wind"))
        assert component is not None
        component.set_parameter(
            Parameter(attribute="p_max_pu", value_kind=ValueKind.CONSTANT, values=(0.9,))
        )

        network.validate_values()


class TestReadingAnOutputHeldInAComponentBody:
    """A generic `ComponentModel` allows an extra and a generated class forbids one, so a
    stored body can carry an output that the typed class refuses on the way back in."""

    def _document(self) -> dict[str, object]:
        return {
            "name": "n",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": ["t0", "t1"],
            "status": "not_run",
            "metadata": {},
            "components": [
                {"component_type": "Bus", "name": "zone_1"},
                {"component_type": "Generator", "name": "gas", "bus": "zone_1", "p": 5.0},
            ],
            "parameters": [],
        }

    def test_a_never_run_document_reads_back_without_the_output(self) -> None:
        from tz_ps_models import NetworkModel

        read = NetworkModel.model_validate(self._document())

        bodies = {c["name"]: c for c in read.model_dump(mode="json")["components"]}
        assert "p" not in bodies["gas"]
        assert bodies["gas"]["bus"] == "zone_1"

    def test_a_solved_document_still_refuses_the_output(self) -> None:
        # Only a document that claims it never ran loses data on a read. A solved one
        # carrying an output the typed class forbids stays an error.
        from pydantic import ValidationError
        from tz_ps_models import NetworkModel

        document = self._document()
        document["status"] = "succeeded"

        with pytest.raises(ValidationError, match="extra_forbidden"):
            NetworkModel.model_validate(document)
