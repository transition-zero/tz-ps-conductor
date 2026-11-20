from __future__ import annotations

from typing import Any

from tz_ps_models.component import ComponentModel, ComponentType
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

    def test_a_shape_with_an_empty_component_field_is_not_checked(self) -> None:
        # Arrange
        components = [_component("Shape", "s", component="", idx="anything")]

        # Act
        unresolved = list_unresolved_references(components, DECLARED, {})

        # Assert
        assert unresolved == []
