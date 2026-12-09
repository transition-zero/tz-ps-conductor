from __future__ import annotations

from tz_ps_models import ComponentType, ParameterGroup
from tz_ps_pypsa import PyPSAFramework
from tz_ps_pypsa.registry import load_registry_document, parse_attributes
from tz_ps_pypsa.registry.attribute_groups import GROUP_BY_NAME, GROUP_OVERRIDES, PAIRED_INPUTS


def _declared() -> dict[str, set[str]]:
    return {
        stem: {a.name for a in parse_attributes(stem, component)}
        for stem, component in load_registry_document()["components"].items()
    }


def _generator() -> ComponentType:
    return PyPSAFramework().get_component_type("Generator")


def _names(component_type: ComponentType) -> list[str]:
    return [p.name for p in component_type.parameter_types]


def test_every_attribute_of_every_type_has_a_group() -> None:
    # Act
    ungrouped = [
        (component_type.name, p.name)
        for component_type in PyPSAFramework().component_types
        for p in component_type.parameter_types
        if p.group is None
    ]

    # Assert
    assert ungrouped == []


def test_attributes_come_in_group_order() -> None:
    # Arrange
    rank = {group: i for i, group in enumerate(ParameterGroup)}

    # Act
    groups = [rank[p.group] for p in _generator().parameter_types if p.group is not None]

    # Assert
    assert groups
    assert groups == sorted(groups)


def test_an_optimised_capacity_comes_straight_after_its_input() -> None:
    # Act
    names = _names(_generator())

    # Assert
    assert names[names.index("p_nom") + 1] == "p_nom_opt"


def test_a_shadow_price_comes_straight_after_its_bound() -> None:
    # Act
    names = _names(_generator())

    # Assert
    assert names[names.index("p_max_pu") + 1] == "mu_upper"
    assert names[names.index("p_min_pu") + 1] == "mu_lower"


def test_a_paired_output_names_its_input_and_shares_its_group() -> None:
    # Arrange
    by_name = {p.name: p for p in _generator().parameter_types}

    # Assert
    assert by_name["p_nom_opt"].paired_input == "p_nom"
    assert by_name["p_nom_opt"].group is by_name["p_nom"].group
    assert by_name["mu_upper"].paired_input == "p_max_pu"


def test_a_name_takes_the_group_of_its_type() -> None:
    # Arrange
    bus = {p.name: p.group for p in PyPSAFramework().get_component_type("Bus").parameter_types}
    line = {p.name: p.group for p in PyPSAFramework().get_component_type("Line").parameter_types}

    # Assert
    assert bus["x"] is ParameterGroup.BASICS
    assert line["x"] is ParameterGroup.ELECTRICAL


def test_a_bus_voltage_result_is_in_the_results_group() -> None:
    # Arrange
    bus = {p.name: p for p in PyPSAFramework().get_component_type("Bus").parameter_types}

    # Assert
    assert bus["v_mag_pu"].group is ParameterGroup.RESULTS
    assert bus["v_ang"].group is ParameterGroup.RESULTS
    assert bus["v_mag_pu"].paired_input is None


def test_no_group_is_given_to_a_name_the_registry_does_not_declare() -> None:
    # Arrange
    declared = _declared()
    every_name = set().union(*declared.values())

    # Act
    stale = [name for name in GROUP_BY_NAME if name not in every_name] + [
        key for key in GROUP_OVERRIDES if key[1] not in declared.get(key[0], set())
    ]

    # Assert
    assert stale == []


def test_no_pairing_names_an_attribute_the_registry_does_not_declare() -> None:
    # Arrange
    declared = _declared()
    every_name = set().union(*declared.values())

    # Act
    stale = [
        name
        for output, inputs in PAIRED_INPUTS.items()
        for name in (output, *inputs)
        if name not in every_name
    ]

    # Assert
    assert stale == []
