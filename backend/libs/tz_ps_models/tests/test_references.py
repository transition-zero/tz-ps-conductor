from __future__ import annotations

from typing import Any

from tz_ps_models.component import ComponentKey, ComponentModel, ComponentType
from tz_ps_models.parameter import (
    FieldReference,
    ParameterType,
    ReferenceKind,
    ReferenceStrength,
    ValueType,
)
from tz_ps_models.references import (
    Referrer,
    build_reference_index,
    list_unresolved_references,
)


def _field(name: str, references: FieldReference | None = None) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name="test_fw",
        value_type=ValueType.STRING,
        display_name=name,
        is_output_field=False,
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
    _type(
        "Meter",
        _field(
            "generator",
            FieldReference(
                kind=ReferenceKind.COMPONENT,
                component_types=("Generator",),
                strength=ReferenceStrength.REQUIRED,
            ),
        ),
        _field("site", FieldReference(kind=ReferenceKind.COMPONENT, component_types=("Bus",))),
    ),
)

BUS = ComponentKey("b", "Bus")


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


class TestReferenceIndex:
    def test_one_index_answers_the_referrers_of_each_target(self) -> None:
        # Arrange
        index = build_reference_index(
            [
                _component("Bus", "b"),
                _component("Bus", "x"),
                _component("Generator", "g", bus="b"),
                _component("Generator", "h", bus="x", carrier="wind"),
            ],
            DECLARED,
        )
        wind = ComponentKey("wind", "Carrier")
        x = ComponentKey("x", "Bus")

        # Act
        answers = {target: index.list_referrers(target) for target in (BUS, x, wind)}

        # Assert
        assert answers == {
            BUS: [Referrer("Generator", "g", "bus", ReferenceStrength.REQUIRED)],
            x: [Referrer("Generator", "h", "bus", ReferenceStrength.REQUIRED)],
            wind: [Referrer("Generator", "h", "carrier", ReferenceStrength.ADVISORY)],
        }

    def test_a_component_is_not_its_own_referrer(self) -> None:
        # Arrange
        index = build_reference_index(
            [
                _component("Shape", "s", component="Shape", idx="s"),
                _component("Shape", "t", component="Shape", idx="s"),
            ],
            DECLARED,
        )

        # Act
        referrers = index.list_referrers(ComponentKey("s", "Shape"))

        # Assert
        assert referrers == [Referrer("Shape", "t", "idx", ReferenceStrength.ADVISORY)]

    def test_a_field_whose_type_another_field_chooses_names_only_that_type(self) -> None:
        # Arrange
        index = build_reference_index(
            [
                _component("Shape", "on_bus", component="Bus", idx="b"),
                _component("Shape", "on_line", component="Line", idx="b"),
            ],
            DECLARED,
        )

        # Act
        referrers = index.list_referrers(BUS)

        # Assert
        assert referrers == [Referrer("Shape", "on_bus", "idx", ReferenceStrength.ADVISORY)]

    def test_a_reference_with_no_strength_is_a_referrer(self) -> None:
        # Arrange
        index = build_reference_index([_component("Meter", "m", site="b")], DECLARED)

        # Act
        referrers = index.list_referrers(BUS)

        # Assert
        assert referrers == [Referrer("Meter", "m", "site", None)]

    def test_type_names_match_lowercased(self) -> None:
        # Arrange
        index = build_reference_index(
            [_component("BUS", "b"), _component("generator", "g", bus="b")], DECLARED
        )
        target = ComponentKey("b", " bus ")

        # Act
        referrers = index.list_referrers(target)
        dependents = index.list_dependents(target)

        # Assert
        assert referrers == [Referrer("Generator", "g", "bus", ReferenceStrength.REQUIRED)]
        assert dependents == [ComponentKey("g", "generator")]

    def test_the_referrers_are_sorted_by_type_then_name_then_attribute(self) -> None:
        # Arrange
        index = build_reference_index(
            [
                _component("Shape", "a", component="Bus", idx="b"),
                _component("Meter", "m", site="b"),
                _component("Generator", "z", bus="b"),
                _component("Generator", "y", bus="b"),
            ],
            DECLARED,
        )

        # Act
        referrers = index.list_referrers(BUS)

        # Assert
        assert [referrer.location for referrer in referrers] == [
            "Generator.y.bus",
            "Generator.z.bus",
            "Meter.m.site",
            "Shape.a.idx",
        ]

    def test_a_component_that_requires_a_dependent_is_a_dependent(self) -> None:
        # Arrange
        index = build_reference_index(
            [
                _component("Meter", "m", generator="g"),
                _component("Generator", "g", bus="b"),
                _component("Bus", "b"),
            ],
            DECLARED,
        )

        # Act
        dependents = index.list_dependents(BUS)

        # Assert
        assert dependents == [ComponentKey("g", "Generator"), ComponentKey("m", "Meter")]

    def test_an_advisory_reference_makes_no_dependent(self) -> None:
        # Arrange
        index = build_reference_index(
            [
                _component("Bus", "b"),
                _component("Shape", "s", component="Bus", idx="b"),
                _component("Meter", "m", site="b"),
            ],
            DECLARED,
        )

        # Act
        dependents = index.list_dependents(BUS)

        # Assert
        assert dependents == []
