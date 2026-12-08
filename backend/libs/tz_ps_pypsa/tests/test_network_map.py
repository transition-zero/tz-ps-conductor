from __future__ import annotations

from tz_ps_pypsa import PyPSAFramework


def test_the_map_reads_only_types_attributes_and_port_families_that_pypsa_declares() -> None:
    # Arrange
    framework = PyPSAFramework()
    declared_map = framework.network_map

    # Act
    undeclared = [
        f"{layer.component_type}.{name}"
        for layer in declared_map.layers
        for component_type in [framework.find_component_type(layer.component_type)]
        for name in (*layer.attributes, *layer.port_families)
        if component_type is None
        or (
            component_type.find_parameter_type(name) is None
            and name not in {family.name for family in component_type.port_families}
        )
    ]

    # Assert
    assert undeclared == []


def test_the_map_places_a_type_by_two_attributes_that_its_own_layer_reads() -> None:
    # Arrange
    declared_map = PyPSAFramework().network_map

    # Act
    placed = [
        layer for layer in declared_map.layers if layer.component_type == declared_map.placed_type
    ]

    # Assert
    assert len(placed) == 1
    assert {declared_map.longitude_attribute, declared_map.latitude_attribute} <= set(
        placed[0].attributes
    )
    assert declared_map.is_origin_unset
