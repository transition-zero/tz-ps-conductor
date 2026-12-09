from __future__ import annotations

from typing import Any

from tz_ps_models.component import ComponentModel, ComponentType, PortFamily
from tz_ps_models.expressions import AttributeKind
from tz_ps_models.parameter import (
    FieldReference,
    ParameterType,
    ReferenceKind,
    ReferenceStrength,
    ValueType,
)
from tz_ps_models.references import list_unresolved_references


def _field(name: str, references: FieldReference | None = None) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name="test_fw",
        value_type=ValueType.STRING,
        display_name=name,
        is_output_field=False,
        kind=AttributeKind.INPUT,
        references=references,
    )


def _type(name: str, *fields: ParameterType) -> ComponentType:
    return ComponentType(
        name=name, framework_name="test_fw", url_token=f"{name.lower()}s", parameter_types=fields
    )


DECLARED = (
    _type("Bus"),
    _type(
        "Generator",
        _field(
            "bus",
            FieldReference(
                kind=ReferenceKind.COMPONENT,
                component_types=("Bus",),
                strength=ReferenceStrength.REQUIRED,
            ),
        ),
        _field(
            "carrier",
            FieldReference(
                kind=ReferenceKind.COMPONENT,
                component_types=("Carrier",),
                strength=ReferenceStrength.ADVISORY,
            ),
        ),
    ),
    _type(
        "Shape",
        _field("component"),
        _field(
            "idx",
            FieldReference(
                kind=ReferenceKind.COMPONENT,
                type_from_field="component",
                strength=ReferenceStrength.ADVISORY,
            ),
        ),
    ),
)


_NAMES_A_BUS = FieldReference(
    kind=ReferenceKind.COMPONENT,
    component_types=("Bus",),
    strength=ReferenceStrength.REQUIRED,
)

_LINK = ComponentType(
    name="Link",
    framework_name="test_fw",
    url_token="links",
    parameter_types=(_field("bus1", _NAMES_A_BUS),),
    port_families=(
        PortFamily(
            name="bus",
            base="bus1",
            input=True,
            pattern=r"^bus(?:[2-9]|[1-9]\d+)(?![\s\S])",
            references=_NAMES_A_BUS,
        ),
    ),
)


class _DefaultedGenerator(ComponentModel):
    """A generated model declares every attribute of its type, each with the registry's
    default, so a component that never wrote one still answers that default."""

    bus: str = "ghost"


def _component(component_type: str, name: str, **values: Any) -> ComponentModel:
    return ComponentModel(component_type=component_type, name=name, **values)


class TestListUnresolvedReferences:
    def test_type_names_match_without_regard_to_case(self) -> None:
        # Arrange
        components = [_component("BUS", "b"), _component("generator", "g", bus="b")]

        # Act
        unresolved = list_unresolved_references(components, DECLARED, {})

        # Assert
        assert unresolved == []

    def test_a_shapes_idx_is_resolved_against_the_type_its_component_field_holds(self) -> None:
        # Arrange
        components = [
            _component("Bus", "b"),
            _component("Shape", "on_bus", component="Bus", idx="b"),
            _component("Shape", "on_line", component="Line", idx="b"),
        ]

        # Act
        unresolved = list_unresolved_references(components, DECLARED, {})

        # Assert
        assert [(each.location, each.target_types) for each in unresolved] == [
            ("Shape.on_line.idx", ("Line",))
        ]

    def test_an_attribute_a_port_family_grows_is_checked(self) -> None:
        """A Link's ``bus2`` is not a declared name: the type's port family grows it, and the
        pattern of that family is what says it names a Bus."""
        # Arrange
        components = [_component("Bus", "b"), _component("Link", "l", bus1="b", bus2="missing")]

        # Act
        unresolved = list_unresolved_references(components, (*DECLARED, _LINK), {})

        # Assert
        assert [each.location for each in unresolved] == ["Link.l.bus2"]

    def test_a_reference_field_the_component_never_wrote_is_not_checked(self) -> None:
        """The walk reads the values a component wrote, never the defaults its class
        declares, so a field left unwritten names nothing to resolve."""
        # Arrange
        component = _DefaultedGenerator(component_type="Generator", name="g")

        # Act
        unresolved = list_unresolved_references([component], DECLARED, {})

        # Assert
        assert unresolved == []

    def test_a_shape_with_an_empty_component_field_is_not_checked(self) -> None:
        # Arrange
        components = [_component("Shape", "s", component="", idx="anything")]

        # Act
        unresolved = list_unresolved_references(components, DECLARED, {})

        # Assert
        assert unresolved == []


def test_a_name_declared_twice_is_read_as_find_reference_reads_it() -> None:
    """A type that declares one name twice holds the last declaration, which is what
    ``find_reference`` answers, so the walk must not read the first one's reference."""
    # Arrange
    names_a_bus = FieldReference(
        kind=ReferenceKind.COMPONENT,
        component_types=("Bus",),
        strength=ReferenceStrength.REQUIRED,
    )
    declared = _type("Node", _field("target", names_a_bus), _field("target"))

    # Act
    walked = declared.build_component_references().declared

    # Assert
    assert declared.find_reference("target") is None
    assert walked == ()


def test_a_reference_declared_on_a_name_a_component_carries_is_not_checked() -> None:
    """``name`` is part of a component's identity, which its metadata does not hold, so a
    reference declared there names nothing to check."""
    # Arrange
    names_a_bus = FieldReference(
        kind=ReferenceKind.COMPONENT,
        component_types=("Bus",),
        strength=ReferenceStrength.REQUIRED,
    )
    declared = (_type("Bus"), _type("Node", _field("name", names_a_bus)))
    held = (ComponentModel(component_type="Node", name="lonely"),)

    # Act
    unresolved = list_unresolved_references(held, declared, {})

    # Assert
    assert unresolved == []
    assert declared[1].build_component_references().declared == ()
