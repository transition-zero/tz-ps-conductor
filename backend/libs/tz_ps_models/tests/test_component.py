"""Tests for ComponentKey and ComponentModel."""

from __future__ import annotations

from typing import Any, ClassVar, Literal

import pytest
from pydantic import ValidationError
from tz_ps_models.component import (
    ComponentKey,
    ComponentModel,
    ComponentType,
    PortFamily,
    get_component_type_name,
)
from tz_ps_models.errors import UnknownFrameworkError
from tz_ps_models.framework import Framework
from tz_ps_models.network import NetworkModel
from tz_ps_models.parameter import (
    FieldReference,
    Parameter,
    ParameterType,
    ReferenceKind,
    ReferenceStrength,
    SeriesSupport,
    ValueKind,
    ValueType,
)


def _build_parameter_type(
    name: str,
    *,
    series_support: SeriesSupport = SeriesSupport.NONE,
    output_field: bool = False,
) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name="pypsa",
        value_type=ValueType.FLOAT,
        display_name=name,
        series_support=series_support,
        is_output_field=output_field,
    )


# ---------------------------------------------------------------------------
# A minimal subclass with optional fields to exercise serialize_write_body's exclude logic.
# ---------------------------------------------------------------------------


class _BusLike(ComponentModel):
    v_nom: float | None = None
    carrier: str | None = None


# ---------------------------------------------------------------------------
# ComponentKey
# ---------------------------------------------------------------------------


def test_component_key_fields() -> None:
    key = ComponentKey(name="bus_1", component_type="Bus")
    assert key.name == "bus_1"
    assert key.component_type == "Bus"


def test_component_key_is_hashable() -> None:
    key = ComponentKey(name="bus_1", component_type="Bus")
    assert {key} == {ComponentKey(name="bus_1", component_type="Bus")}


def test_component_key_equality() -> None:
    assert ComponentKey("bus_1", "Bus") == ComponentKey("bus_1", "Bus")
    assert ComponentKey("bus_1", "Bus") != ComponentKey("bus_2", "Bus")
    assert ComponentKey("bus_1", "Bus") != ComponentKey("bus_1", "Generator")


def test_component_key_is_unpackable() -> None:
    name, component_type = ComponentKey(name="gen_1", component_type="Generator")
    assert name == "gen_1"
    assert component_type == "Generator"


def test_component_key_usable_as_dict_key() -> None:
    d: dict[ComponentKey, int] = {ComponentKey("bus_1", "Bus"): 1}
    assert d[ComponentKey("bus_1", "Bus")] == 1


# ---------------------------------------------------------------------------
# ComponentModel — construction
# ---------------------------------------------------------------------------


def test_valid_construction() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus")
    assert c.name == "bus_1"
    assert c.component_type == "Bus"


def test_empty_name_rejected() -> None:
    with pytest.raises(ValidationError, match="name must be non-empty"):
        ComponentModel(name="", component_type="Bus")


def test_whitespace_only_name_rejected() -> None:
    with pytest.raises(ValidationError, match="name must be non-empty"):
        ComponentModel(name="   ", component_type="Bus")


def test_leading_whitespace_name_rejected() -> None:
    with pytest.raises(ValidationError, match="leading/trailing whitespace"):
        ComponentModel(name=" bus_1", component_type="Bus")


def test_create_a_custom_model() -> None:
    c = ComponentModel(name="custom_model", component_type="SuperComponent")
    assert c.name == "custom_model"
    assert c.component_type == "SuperComponent"


def test_create_a_custom_model_and_meta() -> None:
    c = ComponentModel(  # type: ignore[call-arg]
        name="custom_model", component_type="SuperComponent", p_test=12.34, t_align="left"
    )
    as_dict = c.model_dump()
    assert as_dict["name"] == "custom_model"
    assert as_dict["component_type"] == "SuperComponent"
    assert as_dict["p_test"] == 12.34
    assert as_dict["t_align"] == "left"


def test_trailing_whitespace_name_rejected() -> None:
    with pytest.raises(ValidationError, match="leading/trailing whitespace"):
        ComponentModel(name="bus_1 ", component_type="Bus")


def test_invalid_name_assignment_rejected() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus")
    with pytest.raises(ValidationError, match="name must be non-empty"):
        c.name = ""


# ---------------------------------------------------------------------------
# ComponentModel — component_key
# ---------------------------------------------------------------------------


def test_component_key_matches_fields() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus")
    assert c.component_key == ComponentKey(name="bus_1", component_type="Bus")


def test_component_key_is_component_key_instance() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus")
    assert isinstance(c.component_key, ComponentKey)


# ---------------------------------------------------------------------------
# ComponentModel — serialize_write_body
# ---------------------------------------------------------------------------


def test_serialize_write_body_always_includes_identity_fields() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus")
    wire = c.serialize_write_body()
    assert wire["name"] == "bus_1"
    assert wire["component_type"] == "Bus"


def test_serialize_write_body_excludes_unset_optional_fields() -> None:
    c = _BusLike(name="bus_1", component_type="Bus")
    wire = c.serialize_write_body()
    assert "v_nom" not in wire
    assert "carrier" not in wire


def test_serialize_write_body_includes_explicitly_set_fields() -> None:
    c = _BusLike(name="bus_1", component_type="Bus", v_nom=110.0)
    wire = c.serialize_write_body()
    assert wire["v_nom"] == 110.0


def test_serialize_write_body_excludes_fields_set_to_none() -> None:
    c = _BusLike(name="bus_1", component_type="Bus", v_nom=None)
    wire = c.serialize_write_body()
    assert "v_nom" not in wire


def test_serialize_write_body_returns_dict() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus")
    assert isinstance(c.serialize_write_body(), dict)


# ---------------------------------------------------------------------------
# ComponentModel — metadata
# ---------------------------------------------------------------------------


def test_metadata_defaults_to_empty_dict() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus")
    assert c.model_extra == {}


def test_metadata_accepts_str_values() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus", carrier="AC")  # type: ignore[call-arg]
    assert c.metadata["carrier"] == "AC"


def test_metadata_accepts_float_values() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus", v_nom=110.0)  # type: ignore[call-arg]
    assert c.metadata["v_nom"] == 110.0


def test_metadata_accepts_bool_values() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus", active=True)  # type: ignore[call-arg]
    assert c.metadata["active"] is True


def test_metadata_preserves_bool_not_coerced_to_float() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus", active=True)  # type: ignore[call-arg]
    assert isinstance(c.metadata["active"], bool)


def test_metadata_rejects_invalid_value_type() -> None:
    with pytest.raises(ValidationError):
        ComponentModel(name="bus_1", component_type="Bus", tags=["a", "b"])  # type: ignore[call-arg]


@pytest.mark.parametrize(
    ("attribute", "value"),
    [
        pytest.param("carrier", "gas\x00", id="text holding the NUL character"),
        pytest.param("p_max_pu", [0.5, 0.6], id="a series on an attribute that takes none"),
        pytest.param(
            "efficiency", {0.0: 0.0, 1.0: 0.5}, id="a curve on an attribute that takes none"
        ),
        pytest.param("label", object(), id="a value of no supported type"),
    ],
)
def test_a_refused_attribute_value_is_located_at_its_attribute(
    attribute: str, value: object
) -> None:
    # Act
    with pytest.raises(ValidationError) as raised:
        ComponentModel.model_validate(
            {"name": "gas", "component_type": "Generator", attribute: value}
        )

    # Assert
    assert [error["loc"] for error in raised.value.errors()] == [(attribute,)]


def test_every_refused_attribute_value_is_located_in_one_error() -> None:
    # Act
    with pytest.raises(ValidationError) as raised:
        ComponentModel.model_validate(
            {"name": "gas", "component_type": "Generator", "carrier": "gas\x00", "p_nom": [1.0]}
        )

    # Assert
    assert [error["loc"] for error in raised.value.errors()] == [("carrier",), ("p_nom",)]


class _CurveCapable(ComponentModel):
    curve_fields: ClassVar[frozenset[str]] = frozenset({"capital_cost"})


@pytest.mark.parametrize(
    "curve",
    [
        pytest.param({"0": 0.0, "0.0": 9.0}, id="a breakpoint written twice"),
        pytest.param({"zero": 0.0}, id="a breakpoint that is not a number"),
    ],
)
def test_a_refused_curve_is_located_at_its_attribute(curve: dict[str, float]) -> None:
    # Act
    with pytest.raises(ValidationError) as raised:
        _CurveCapable.model_validate(
            {"name": "gas", "component_type": "Generator", "capital_cost": curve}
        )

    # Assert
    assert [error["loc"] for error in raised.value.errors()] == [("capital_cost",)]


def test_metadata_accepts_int_values() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus", build_year=2020)  # type: ignore[call-arg]
    assert c.metadata["build_year"] == 2020
    assert isinstance(c.metadata["build_year"], int)


def test_metadata_accepts_mixed_value_types() -> None:
    # dict[str, Any]: mypy matches **kwargs against every field, and `unmapped`
    # is an invariant dict, so a narrower value type collides with it.
    meta: dict[str, Any] = {"label": "zone_1", "v_nom": 110.0, "active": True}
    c = ComponentModel(name="bus_1", component_type="Bus", **meta)
    for key, value in meta.items():
        assert c.metadata[key] == value


def test_metadata_is_a_dict() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus", v_nom=110.0)  # type: ignore[call-arg]
    assert isinstance(c.metadata, dict)


def test_metadata_excludes_name() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus", v_nom=110.0)  # type: ignore[call-arg]
    assert "name" not in c.metadata


def test_metadata_excludes_component_type() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus", v_nom=110.0)  # type: ignore[call-arg]
    assert "component_type" not in c.metadata


def test_metadata_excludes_none_values() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus")
    assert all(v is not None for v in c.metadata.values())


def test_serialize_write_body_includes_custom_when_set() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus", v_nom=110.0)  # type: ignore[call-arg]
    assert c.serialize_write_body()["v_nom"] == 110.0


# ---------------------------------------------------------------------------
# ComponentModel — equality
# ---------------------------------------------------------------------------


def test_equal_when_name_type_and_metadata_match() -> None:
    a = ComponentModel(name="bus_1", component_type="Bus", v_nom=110.0)  # type: ignore[call-arg]
    b = ComponentModel(name="bus_1", component_type="Bus", v_nom=110.0)  # type: ignore[call-arg]
    assert a == b


def test_not_equal_when_metadata_differs() -> None:
    a = ComponentModel(name="bus_1", component_type="Bus", v_nom=110.0)  # type: ignore[call-arg]
    b = ComponentModel(name="bus_1", component_type="Bus", v_nom=220.0)  # type: ignore[call-arg]
    assert a != b


def test_not_equal_when_name_differs() -> None:
    a = ComponentModel(name="bus_1", component_type="Bus")
    b = ComponentModel(name="bus_2", component_type="Bus")
    assert a != b


def test_metadata_validator_handles_non_dict_input() -> None:
    """Validate a model instance — Pydantic passes the instance (not a dict) to
    the before-validator; it must pass through untouched."""
    c = ComponentModel(name="bus_1", component_type="Bus")
    copy = ComponentModel.model_validate(c)
    assert copy.name == "bus_1"
    assert copy.component_type == "Bus"


def test_not_equal_when_component_type_differs() -> None:
    a = ComponentModel(name="gen_1", component_type="Generator")
    b = ComponentModel(name="gen_1", component_type="Bus")
    assert a != b


def test_not_equal_to_non_component() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus")
    a: object = "bus_1"
    b: object = 42
    assert c != a
    assert c != b


def test_not_equal_across_subclasses() -> None:
    # Pydantic's __eq__ requires the same model class; a base ComponentModel
    # and a subclass instance are never equal even if their fields match.
    base = ComponentModel(name="bus_1", component_type="Bus")
    sub = _BusLike(name="bus_1", component_type="Bus")
    assert base != sub


# ---------------------------------------------------------------------------
# ComponentType — framework
# ---------------------------------------------------------------------------


class _MockFramework(Framework):
    def __init__(self, name: str) -> None:
        self._name = name

    @property
    def name(self) -> str:
        return self._name

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(name=data["name"], component_type="test")

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError("`import_network` not implemented")


@pytest.fixture(autouse=True)
def _clear_framework_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


def test_component_type_framework_returns_registered_framework() -> None:
    fw = Framework.register(_MockFramework("pypsa"))
    component_type = ComponentType(name="Bus", framework_name="pypsa", url_token="Buses")
    assert component_type.framework is fw


def test_component_type_framework_raises_for_unregistered_framework() -> None:
    component_type = ComponentType(name="Bus", framework_name="unknown", url_token="Buses")
    with pytest.raises(UnknownFrameworkError, match="not registered"):
        _ = component_type.framework


class _SeriesCapable(ComponentModel):
    """A subclass declaring per-attribute series capability, as generated models do."""

    series_fields = frozenset({"marginal_cost", "p_max_pu"})


def test_base_component_model_declares_no_series_capability() -> None:
    assert ComponentModel.series_fields == frozenset()


def test_a_subclass_can_declare_series_capable_attributes() -> None:
    assert _SeriesCapable.series_fields == frozenset({"marginal_cost", "p_max_pu"})


def test_component_type_series_fields_default_empty() -> None:
    component_type = ComponentType(name="Bus", framework_name="pypsa", url_token="buses")
    assert component_type.series_fields == frozenset()


def test_component_type_series_fields_derive_from_parameter_types() -> None:
    # series_fields is the set of parameter types that support a series.
    component_type = ComponentType(
        name="Generator",
        framework_name="pypsa",
        url_token="generators",
        parameter_types=(
            _build_parameter_type("p_max_pu", series_support=SeriesSupport.OPTIONAL),
            _build_parameter_type("marginal_cost", series_support=SeriesSupport.OPTIONAL),
            _build_parameter_type("p_nom"),  # static-only -> excluded
        ),
    )
    assert component_type.series_fields == frozenset({"marginal_cost", "p_max_pu"})


def test_series_fields_exclude_output_parameter_types() -> None:
    # series_fields is import capability: an output parameter is never imported,
    # so it is excluded even if it were marked series-supporting.
    component_type = ComponentType(
        name="Generator",
        framework_name="pypsa",
        url_token="generators",
        parameter_types=(
            _build_parameter_type("p_max_pu", series_support=SeriesSupport.OPTIONAL),
            _build_parameter_type("p", series_support=SeriesSupport.OPTIONAL, output_field=True),
        ),
    )
    assert component_type.series_fields == frozenset({"p_max_pu"})


def test_component_type_parameter_types_serialise_as_an_ordered_list() -> None:
    # parameter_types is an ordered tuple -> a deterministic list on the wire;
    # series_fields is derived from it, not stored.
    component_type = ComponentType(
        name="Generator",
        framework_name="pypsa",
        url_token="generators",
        parameter_types=(
            _build_parameter_type("p_max_pu", series_support=SeriesSupport.OPTIONAL),
            _build_parameter_type("marginal_cost", series_support=SeriesSupport.OPTIONAL),
        ),
    )
    dumped = component_type.model_dump()
    assert isinstance(dumped["parameter_types"], list)
    assert [p["name"] for p in dumped["parameter_types"]] == ["p_max_pu", "marginal_cost"]


class TestParameterType:
    def test_construction_and_defaults(self) -> None:
        parameter_type = _build_parameter_type("p_max_pu", series_support=SeriesSupport.OPTIONAL)
        assert parameter_type.name == "p_max_pu"
        assert parameter_type.value_type is ValueType.FLOAT
        assert parameter_type.series_support is SeriesSupport.OPTIONAL
        assert parameter_type.is_output_field is False


class _TypedBus(ComponentModel):
    component_type: Literal["Bus"] = "Bus"


class TestComponentTypeName:
    def test_reads_the_declared_default(self) -> None:
        assert get_component_type_name(_TypedBus) == "Bus"

    def test_class_without_a_default_is_rejected(self) -> None:
        with pytest.raises(TypeError, match="ComponentModel declares no component_type default"):
            get_component_type_name(ComponentModel)

    def test_a_class_that_is_not_a_component_model_is_rejected(self) -> None:
        with pytest.raises(TypeError, match="must be a ComponentModel subclass, not <class 'int'>"):
            get_component_type_name(int)  # type: ignore[arg-type]

    def test_a_non_class_is_rejected(self) -> None:
        with pytest.raises(TypeError, match="must be a ComponentModel subclass, not 'Bus'"):
            get_component_type_name("Bus")  # type: ignore[arg-type]


class TestUnmappedValues:
    """Values a framework declares nothing about. A typed model forbids attributes
    outside its registry, which is what makes an undeclared one a 422 on the write
    path - so they are carried in a declared field instead of as loose attributes.
    """

    def test_a_component_carries_values_nothing_declares(self) -> None:
        component = ComponentModel(
            name="b1", component_type="Bus", unmapped={"country": "DE", "offshore": False}
        )

        assert component.unmapped == {"country": "DE", "offshore": False}

    def test_it_defaults_to_empty_rather_than_none(self) -> None:
        # Absence is an empty mapping, so a caller never has to test for None first.
        assert ComponentModel(name="b1", component_type="Bus").unmapped == {}

    def test_text_and_numbers_are_both_carried(self) -> None:
        # The reason this field exists rather than a parameter: a parameter holds
        # numbers, and a framework's own columns are not all numeric.
        component = ComponentModel(
            name="l1",
            component_type="Link",
            unmapped={"tags": "hydrogen", "voltage": 380.0, "reversed": True},
        )

        assert component.unmapped["tags"] == "hydrogen"
        assert component.unmapped["voltage"] == 380.0
        assert component.unmapped["reversed"] is True

    def test_it_is_not_reported_as_metadata(self) -> None:
        # `metadata` is a flat mapping of attribute to scalar; nesting a dict inside
        # it would break every consumer that reads a value straight out of it.
        component = ComponentModel(name="b1", component_type="Bus", unmapped={"country": "DE"})

        assert "unmapped" not in component.metadata

    def test_it_survives_a_round_trip(self) -> None:
        component = ComponentModel(name="b1", component_type="Bus", unmapped={"country": "DE"})

        restored = ComponentModel.model_validate(component.model_dump())

        assert restored.unmapped == {"country": "DE"}


class TestUnmappedOnTheWire:
    def test_an_empty_unmapped_stays_off_the_wire(self) -> None:
        # A body read back has to be one the write path accepts, and the write path
        # refuses this field outright. Emitting an empty one made every imported
        # component's own body a 422 when sent back.
        component = ComponentModel(name="b1", component_type="Bus", unmapped={})

        assert "unmapped" not in component.serialize_write_body()

    def test_a_populated_unmapped_is_on_the_wire(self) -> None:
        component = ComponentModel(name="b1", component_type="Bus", unmapped={"country": "DE"})

        assert component.serialize_write_body()["unmapped"] == {"country": "DE"}


class TestUnmappedInAStoredNetwork:
    def test_an_empty_unmapped_stays_out_of_the_stored_body(self) -> None:
        # The stored body is what a warehouse writes. An empty key carries nothing and
        # would appear in the diff of every component of every network on first save.
        component = ComponentModel(name="b1", component_type="Bus", unmapped={})

        assert "unmapped" not in component.serialize_stored_body()

    def test_a_populated_unmapped_is_stored(self) -> None:
        component = ComponentModel(name="b1", component_type="Bus", unmapped={"country": "DE"})

        assert component.serialize_stored_body()["unmapped"] == {"country": "DE"}


class TestListAttributeNames:
    def test_declared_then_extra_then_explicit(self) -> None:
        component = _BusLike(name="b1", component_type="Bus", v_nom=380.0, country="DE")  # type: ignore[call-arg]
        component.set_parameter(
            Parameter(attribute="x_pu", values=(0.1,), value_kind=ValueKind.CONSTANT)
        )

        assert component.list_attribute_names() == ["v_nom", "carrier", "country", "x_pu"]

    def test_a_constant_on_a_declared_field_is_named_once(self) -> None:
        component = _BusLike(name="b1", component_type="Bus", v_nom=380.0)
        component.set_parameter(
            Parameter(attribute="v_nom", values=(380.0,), value_kind=ValueKind.CONSTANT)
        )

        assert component.list_attribute_names().count("v_nom") == 1

    def test_the_identity_fields_are_not_attributes(self) -> None:
        component = _BusLike(name="b1", component_type="Bus", unmapped={"country": "DE"})

        assert component.list_attribute_names() == ["v_nom", "carrier"]


def _generator_type() -> ComponentType:
    return ComponentType(
        name="Generator",
        framework_name="pypsa",
        url_token="generators",
        parameter_types=(
            _build_parameter_type("p", series_support=SeriesSupport.OPTIONAL, output_field=True),
            _build_parameter_type("p_max_pu", series_support=SeriesSupport.OPTIONAL),
        ),
    )


class TestDropOutputs:
    def test_an_output_held_as_a_parameter_goes(self) -> None:
        component = ComponentModel(name="gas", component_type="Generator")
        component.set_parameter(
            Parameter(attribute="p", values=(1.0, 2.0)), capable=frozenset({"p"})
        )

        component.drop_outputs(_generator_type())

        assert component.find_parameter("p") is None

    def test_an_output_held_as_an_extra_goes(self) -> None:
        # An extra is not a parameter, so remove_parameter never reaches it.
        component = ComponentModel(name="gas", component_type="Generator")
        component.p = 5.0

        component.drop_outputs(_generator_type())

        assert component.model_extra == {}

    def test_an_input_stays_in_either_store(self) -> None:
        component = ComponentModel(name="gas", component_type="Generator")
        component.p_max_pu = 0.5
        component.set_parameter(
            Parameter(attribute="marginal_cost", values=(3.0,), value_kind=ValueKind.CONSTANT)
        )

        component.drop_outputs(_generator_type())

        assert component.model_extra == {"p_max_pu": 0.5}
        assert component.find_parameter("marginal_cost") is not None


_BUS_REFERENCE = FieldReference(
    kind=ReferenceKind.COMPONENT, component_types=("Bus",), strength=ReferenceStrength.REQUIRED
)


def _numbered_family(name: str, base: str, *, input: bool) -> PortFamily:
    return PortFamily(
        name=name,
        base=base,
        input=input,
        pattern=rf"^{name}(?:[2-9]|[1-9]\d+)(?![\s\S])",
        references=_BUS_REFERENCE if name == "bus" else None,
    )


def _link_type() -> ComponentType:
    return ComponentType(
        name="Link",
        framework_name="pypsa",
        url_token="links",
        parameter_types=(
            _build_parameter_type("bus1").model_copy(update={"references": _BUS_REFERENCE}),
            _build_parameter_type("efficiency", series_support=SeriesSupport.OPTIONAL),
            _build_parameter_type("p1", series_support=SeriesSupport.REQUIRED, output_field=True),
        ),
        port_families=(
            _numbered_family("bus", "bus1", input=True),
            _numbered_family("efficiency", "efficiency", input=True),
            _numbered_family("p", "p1", input=False),
        ),
    )


@pytest.mark.parametrize("name", ["efficiency1", "efficiency02", "efficiency2\n", "xefficiency2"])
def test_a_name_the_pattern_does_not_fully_match_answers_no_family(name: str) -> None:
    assert _link_type().find_parameter_type(name) is None


class TestAFamilyMember:
    @pytest.mark.parametrize("name", ["efficiency2", "efficiency10"])
    def test_answers_its_family_base(self, name: str) -> None:
        found = _link_type().find_parameter_type(name)

        assert found is not None and found.name == "efficiency"

    def test_a_declared_name_answers_itself(self) -> None:
        found = _link_type().find_parameter_type("bus1")

        assert found is not None and found.name == "bus1"

    def test_answers_its_family_reference(self) -> None:
        assert _link_type().find_reference("bus2") == _BUS_REFERENCE
        assert _link_type().find_reference("efficiency2") is None

    def test_of_an_output_family_is_an_output(self) -> None:
        link_type = _link_type()

        assert link_type.is_output_attribute("p2") is True
        assert link_type.is_output_attribute("bus2") is False
        assert link_type.is_output_attribute("p02") is False


class TestTheLookupFollowsTheFields:
    def test_after_parameter_types_are_assigned(self) -> None:
        link = _link_type()
        assert link.find_parameter_type("bus1") is not None

        link.parameter_types = (_build_parameter_type("bus0"),)

        assert link.find_parameter_type("bus1") is None
        assert link.find_parameter_type("bus0") is not None

    def test_after_a_copy_updates_the_port_families(self) -> None:
        link = _link_type()
        assert link.find_parameter_type("efficiency2") is not None

        copied = link.model_copy(update={"port_families": ()})

        assert copied.find_parameter_type("efficiency2") is None
        assert link.find_parameter_type("efficiency2") is not None

    def test_a_looked_up_type_still_equals_a_fresh_one(self) -> None:
        link = _link_type()
        link.find_parameter_type("efficiency2")

        assert link == _link_type()


def test_two_equal_types_stay_equal_after_one_is_looked_up() -> None:
    looked_up, untouched = _link_type(), _link_type()
    assert looked_up == untouched

    assert looked_up.find_parameter_type("bus1") is not None
    assert looked_up.find_parameter_type("efficiency2") is not None

    assert looked_up == untouched
    assert untouched == looked_up
