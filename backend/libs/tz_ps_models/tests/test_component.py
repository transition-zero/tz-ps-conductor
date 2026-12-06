"""Tests for ComponentKey and ComponentModel."""

from __future__ import annotations

from typing import Any, ClassVar, Literal

import pytest
from pydantic import ValidationError, model_validator
from tz_ps_models.component import (
    MEMOISED_NAME_LIMIT,
    ComponentKey,
    ComponentModel,
    ComponentType,
    PortFamily,
    get_component_type_name,
)
from tz_ps_models.errors import UnknownFrameworkError
from tz_ps_models.expressions import AttributeKind
from tz_ps_models.framework import Framework
from tz_ps_models.network import NetworkModel
from tz_ps_models.parameter import (
    FieldReference,
    Parameter,
    ParameterGroup,
    ParameterType,
    ReferenceKind,
    ReferenceStrength,
    SeriesSupport,
    ValueKind,
    ValueType,
)
from tz_ps_models.values import normalise_series


def _build_parameter_type(
    name: str,
    *,
    series_support: SeriesSupport = SeriesSupport.NONE,
    output_field: bool = False,
    group: ParameterGroup | None = None,
    paired_input: str | None = None,
) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name="pypsa",
        value_type=ValueType.FLOAT,
        display_name=name,
        series_support=series_support,
        is_output_field=output_field,
        kind=AttributeKind.RESULT if output_field else AttributeKind.INPUT,
        group=group,
        paired_input=paired_input,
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


def test_empty_name_rejected() -> None:
    with pytest.raises(ValidationError, match="name must be non-empty"):
        ComponentModel(name="", component_type="Bus")


def test_whitespace_only_name_rejected() -> None:
    with pytest.raises(ValidationError, match="name must be non-empty"):
        ComponentModel(name="   ", component_type="Bus")


def test_leading_whitespace_name_rejected() -> None:
    with pytest.raises(ValidationError, match="leading/trailing whitespace"):
        ComponentModel(name=" bus_1", component_type="Bus")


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


# ---------------------------------------------------------------------------
# ComponentModel — serialize_write_body
# ---------------------------------------------------------------------------


def test_serialize_write_body_always_includes_identity_fields() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus")
    wire = c.serialize_write_body()
    assert wire["name"] == "bus_1"
    assert wire["component_type"] == "Bus"


def test_serialize_write_body_excludes_fields_set_to_none() -> None:
    c = _BusLike(name="bus_1", component_type="Bus", v_nom=None)
    wire = c.serialize_write_body()
    assert "v_nom" not in wire


# ---------------------------------------------------------------------------
# ComponentModel — metadata
# ---------------------------------------------------------------------------


def test_metadata_defaults_to_empty_dict() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus")
    assert c.model_extra == {}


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


def test_metadata_excludes_component_type() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus", v_nom=110.0)  # type: ignore[call-arg]
    assert "component_type" not in c.metadata


def test_metadata_excludes_none_values() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus")
    assert all(v is not None for v in c.metadata.values())


# ---------------------------------------------------------------------------
# ComponentModel — equality
# ---------------------------------------------------------------------------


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


class _PortLikeRefusal(ComponentModel):
    """A subclass whose validator takes the attribute away before it refuses the value,
    as ``Link._validate_each_port_attribute`` does for a port attribute."""

    series_fields = frozenset({"extra_port"})

    @model_validator(mode="after")
    def _validate_the_extra_port(self) -> _PortLikeRefusal:
        extras = self.__pydantic_extra__ or {}
        if isinstance(extras.get("extra_port"), str):
            del extras["extra_port"]
            raise ValueError("extra_port must not hold text")
        return self


def test_base_component_model_declares_no_series_capability() -> None:
    assert ComponentModel.series_fields == frozenset()


def test_a_subclass_can_declare_series_capable_attributes() -> None:
    assert _SeriesCapable.series_fields == frozenset({"marginal_cost", "p_max_pu"})


def test_component_type_series_fields_default_empty() -> None:
    component_type = ComponentType(name="Bus", framework_name="pypsa", url_token="buses")
    assert component_type.series_fields == frozenset()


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


class TestListHeldAttributes:
    def test_a_value_of_any_type_and_an_unmapped_column_are_held_and_a_series_is_not(
        self,
    ) -> None:
        # Arrange
        component = _BusLike(
            name="b1", component_type="Bus", carrier="AC", unmapped={"country": "DE"}
        )
        component.set_parameter(
            Parameter(attribute="x_pu", values=(0.1,), value_kind=ValueKind.CONSTANT)
        )
        component.set_parameter(
            Parameter(attribute="v_mag_pu_set", values=(1.0, 1.1)),
            capable=frozenset({"v_mag_pu_set"}),
        )

        # Act
        held = component.list_held_attributes()

        # Assert
        assert held == ["carrier", "country", "x_pu"]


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
    def test_an_output_held_as_an_extra_goes(self) -> None:
        # An extra is not a parameter, so remove_parameter never reaches it.
        component = ComponentModel(name="gas", component_type="Generator")
        component.p = 5.0

        component.drop_outputs(_generator_type())

        assert component.model_extra == {}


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
    def test_answers_its_family_reference(self) -> None:
        assert _link_type().find_reference("bus2") == _BUS_REFERENCE
        assert _link_type().find_reference("efficiency2") is None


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

    def test_an_output_answer_follows_assigned_parameter_types(self) -> None:
        link = _link_type()
        assert link.is_output_attribute("p1")

        link.parameter_types = (_build_parameter_type("p1"),)

        assert not link.is_output_attribute("p1")

    def test_an_output_answer_follows_a_copy_that_updates_the_port_families(self) -> None:
        link = _link_type()
        assert link.is_output_attribute("p2")

        copied = link.model_copy(update={"port_families": ()})

        assert not copied.is_output_attribute("p2")
        assert link.is_output_attribute("p2")

    def test_an_output_answer_follows_a_field_changed_in_place(self) -> None:
        link = _link_type()
        assert link.is_output_attribute("p1")
        found = link.find_parameter_type("p1")
        assert found is not None

        found.is_output_field = False

        assert not link.is_output_attribute("p1")

    def test_an_attribute_is_looked_up_once(self) -> None:
        link, looked_up = _build_counting_link()

        answers = [link.is_output_attribute("p2"), link.is_output_attribute("p2")]

        assert answers == [True, True]
        assert looked_up == ["p2"]

    def test_a_full_memo_still_answers_without_keeping_the_answer(self) -> None:
        link, looked_up = _build_counting_link()
        for index in range(MEMOISED_NAME_LIMIT):
            link.is_output_attribute(f"undeclared_{index}")
        looked_up.clear()

        answers = [link.is_output_attribute("p2"), link.is_output_attribute("p2")]

        assert answers == [True, True]
        assert looked_up == ["p2", "p2"]


def _build_counting_link() -> tuple[ComponentType, list[str]]:
    looked_up: list[str] = []

    class _Counting(ComponentType):
        def find_parameter_type(self, attribute: str) -> ParameterType | None:
            looked_up.append(attribute)
            return super().find_parameter_type(attribute)

    return _Counting.model_validate(_link_type().model_dump()), looked_up


def test_two_equal_types_stay_equal_after_one_is_looked_up() -> None:
    looked_up, untouched = _link_type(), _link_type()
    assert looked_up == untouched

    assert looked_up.find_parameter_type("bus1") is not None
    assert looked_up.find_parameter_type("efficiency2") is not None
    assert looked_up.is_output_attribute("p1")

    assert looked_up == untouched
    assert untouched == looked_up


def _build_pairing(
    *, input_group: ParameterGroup, output_group: ParameterGroup, paired_input: str
) -> ComponentType:
    return ComponentType(
        name="Generator",
        framework_name="pypsa",
        url_token="generators",
        parameter_types=(
            _build_parameter_type("p_nom", group=input_group),
            _build_parameter_type(
                "p_nom_opt", output_field=True, group=output_group, paired_input=paired_input
            ),
        ),
    )


class TestPairedInput:
    def test_an_output_pairs_with_a_declared_input_in_its_group(self) -> None:
        # Act
        component_type = _build_pairing(
            input_group=ParameterGroup.CAPACITY,
            output_group=ParameterGroup.CAPACITY,
            paired_input="p_nom",
        )

        # Assert
        assert component_type.parameter_types[1].paired_input == "p_nom"

    def test_a_pairing_naming_an_undeclared_input_is_refused(self) -> None:
        # Act / Assert
        with pytest.raises(ValidationError, match="p_nom_max"):
            _build_pairing(
                input_group=ParameterGroup.CAPACITY,
                output_group=ParameterGroup.CAPACITY,
                paired_input="p_nom_max",
            )

    def test_a_pairing_with_an_input_in_another_group_is_refused(self) -> None:
        # Act / Assert
        with pytest.raises(ValidationError, match="group"):
            _build_pairing(
                input_group=ParameterGroup.CAPACITY,
                output_group=ParameterGroup.RESULTS,
                paired_input="p_nom",
            )

    def test_a_pairing_naming_an_output_is_refused(self) -> None:
        # Arrange
        paired = _build_parameter_type(
            "p_nom_opt", output_field=True, group=ParameterGroup.CAPACITY, paired_input="p_nom_opt"
        )

        # Act / Assert
        with pytest.raises(ValidationError, match="p_nom_opt"):
            ComponentType(
                name="Generator",
                framework_name="pypsa",
                url_token="generators",
                parameter_types=(paired,),
            )

    def test_an_input_naming_a_paired_input_is_refused(self) -> None:
        # Arrange
        parameter_types = (
            _build_parameter_type("p_nom", group=ParameterGroup.CAPACITY),
            _build_parameter_type("p_nom_max", group=ParameterGroup.CAPACITY, paired_input="p_nom"),
        )

        # Act / Assert
        with pytest.raises(ValidationError, match="is an input"):
            ComponentType(
                name="Generator",
                framework_name="pypsa",
                url_token="generators",
                parameter_types=parameter_types,
            )

    def test_the_groups_are_in_column_order(self) -> None:
        # Assert
        assert [group.value for group in ParameterGroup] == [
            "basics",
            "electrical",
            "capacity",
            "costs",
            "operation",
            "storage",
            "unit_commitment",
            "maintenance",
            "emissions",
            "constraint",
            "model_settings",
            "time",
            "spores",
            "results",
        ]


class TestTheSeriesNameCache:
    """``_series_field_names`` answers from a cache. Each test here changes a component by
    one path and reads the answer before and after, so a path that does not clear the cache
    fails."""

    @staticmethod
    def _build_component() -> _SeriesCapable:
        component = _SeriesCapable(name="gas", component_type="Generator")
        component.p_max_pu = (0.1, 0.2)
        return component

    def test_a_series_written_over_a_static_is_answered(self) -> None:
        # Arrange
        component = _SeriesCapable(name="gas", component_type="Generator")
        assert component._series_field_names() == frozenset()

        # Act
        component.p_max_pu = (0.1, 0.2)

        # Assert
        assert component._series_field_names() == frozenset({"p_max_pu"})

    def test_a_static_written_over_a_series_is_answered(self) -> None:
        # Arrange
        component = self._build_component()
        assert component._series_field_names() == frozenset({"p_max_pu"})

        # Act
        component.p_max_pu = 0.5

        # Assert
        assert component._series_field_names() == frozenset()

    def test_a_series_cleared_by_an_empty_one_is_answered(self) -> None:
        # Arrange
        component = self._build_component()
        assert component._series_field_names() == frozenset({"p_max_pu"})

        # Act
        component.p_max_pu = ()

        # Assert
        assert component._series_field_names() == frozenset()

    def test_a_removed_parameter_is_answered(self) -> None:
        # Arrange
        component = self._build_component()
        assert component._series_field_names() == frozenset({"p_max_pu"})

        # Act
        component.remove_parameter("p_max_pu")

        # Assert
        assert component._series_field_names() == frozenset()

    def test_a_series_held_as_an_extra_and_then_deleted_is_answered(self) -> None:
        # ``_drop_every_output`` deletes an output an extra holds, which no parameter store
        # sees.
        # Arrange
        component = ComponentModel(name="gas", component_type="Generator")
        component._write_field("p", normalise_series((1.0, 2.0)))
        assert component._series_field_names() == frozenset({"p"})

        # Act
        delattr(component, "p")

        # Assert
        assert component._series_field_names() == frozenset()

    def test_a_metadata_extra_written_over_a_series_extra_is_answered(self) -> None:
        # Arrange
        component = ComponentModel(name="gas", component_type="Generator")
        component._write_field("p", normalise_series((1.0, 2.0)))
        assert component._series_field_names() == frozenset({"p"})

        # Act
        component.p = "offline"

        # Assert
        assert component._series_field_names() == frozenset()

    def test_a_model_built_by_construct_starts_with_no_answer_of_its_own(self) -> None:
        # ``model_construct`` runs no validator, so nothing fills the cache on the way in.
        # Act
        component = _SeriesCapable.model_construct(
            name="gas", component_type="Generator", p_max_pu=normalise_series((0.1, 0.2))
        )

        # Assert
        assert component._series_field_names() == frozenset({"p_max_pu"})

    def test_a_copy_updated_to_a_static_answers_for_itself_and_leaves_the_source_alone(
        self,
    ) -> None:
        # Arrange
        component = self._build_component()
        assert component._series_field_names() == frozenset({"p_max_pu"})

        # Act
        copied = component.model_copy(update={"p_max_pu": 0.5})

        # Assert
        assert copied._series_field_names() == frozenset()
        assert component._series_field_names() == frozenset({"p_max_pu"})

    def test_a_copy_that_drops_the_series_answers_for_itself(self) -> None:
        # Arrange
        component = self._build_component()
        copied = component.model_copy()
        assert copied._series_field_names() == frozenset({"p_max_pu"})

        # Act
        copied.remove_parameter("p_max_pu")

        # Assert
        assert copied._series_field_names() == frozenset()
        assert component._series_field_names() == frozenset({"p_max_pu"})

    def test_a_component_restored_from_a_state_without_the_cache_is_answered(self) -> None:
        """A state written before the cache existed holds no answer for it, so a read of
        the field raises until the restore clears it."""
        # Arrange
        component = self._build_component()
        state = component.__getstate__()
        private = dict(state["__pydantic_private__"] or {})
        private.pop("_series_names", None)
        restored = _SeriesCapable.__new__(_SeriesCapable)

        # Act
        restored.__setstate__({**state, "__pydantic_private__": private})

        # Assert
        assert restored._series_field_names() == frozenset({"p_max_pu"})

    def test_an_assignment_a_validator_refuses_after_it_removes_the_series_is_answered(
        self,
    ) -> None:
        """A validator can take the attribute away and then refuse the value, which
        ``Link._validate_each_port_attribute`` does for a port attribute. The component
        no longer holds the series, so the answer must not name it."""
        # Arrange
        component = _PortLikeRefusal(name="gas", component_type="Generator")
        component.extra_port = (0.1, 0.2)
        assert component._series_field_names() == frozenset({"extra_port"})

        # Act
        with pytest.raises(ValidationError):
            component.extra_port = "refused"

        # Assert
        assert component._series_field_names() == frozenset()
        assert [parameter.attribute for parameter in component.parameters] == []
