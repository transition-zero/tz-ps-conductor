from __future__ import annotations

import logging

import pytest
from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.component_types import build_component_types
from tz_ps_calliope.registry import load_registry
from tz_ps_calliope.registry.attribute_groups import GROUP_BY_NAME, PAIRED_INPUTS
from tz_ps_models import ComponentType, ParameterGroup


def _tech() -> ComponentType:
    return CalliopeFramework().get_component_type("Tech")


def _names(component_type: ComponentType) -> list[str]:
    return [p.name for p in component_type.parameter_types]


def test_every_attribute_of_every_type_has_a_group(caplog: pytest.LogCaptureFixture) -> None:
    # Act
    with caplog.at_level(logging.WARNING, logger="tz_ps_calliope.component_types"):
        build_component_types(load_registry())

    # Assert
    assert [r.getMessage() for r in caplog.records if "no attribute group" in r.getMessage()] == []


def test_attributes_come_in_group_order() -> None:
    # Arrange
    rank = {group: i for i, group in enumerate(ParameterGroup)}

    # Act
    ranks = {
        component_type.name: [rank[p.group] for p in component_type.parameter_types if p.group]
        for component_type in CalliopeFramework().component_types
    }

    # Assert
    assert all(values and values == sorted(values) for values in ranks.values())


def test_a_decision_variable_comes_straight_after_its_bound() -> None:
    # Act
    names = _names(_tech())

    # Assert
    assert names[names.index("flow_cap_max") + 1] == "flow_cap"


def test_an_investment_cost_comes_straight_after_its_unit_cost() -> None:
    # Act
    names = _names(_tech())

    # Assert
    assert names[names.index("cost_flow_cap") + 1] == "cost_investment_flow_cap"


def test_a_paired_output_names_its_input_and_shares_its_group() -> None:
    # Arrange
    by_name = {p.name: p for p in _tech().parameter_types}

    # Assert
    assert by_name["flow_cap"].paired_input == "flow_cap_max"
    assert by_name["flow_cap"].group is by_name["flow_cap_max"].group
    assert by_name["cost_investment_flow_cap"].paired_input == "cost_flow_cap"


def test_the_identity_fields_of_a_tech_node_are_basics() -> None:
    # Arrange
    by_name = {
        p.name: p for p in CalliopeFramework().get_component_type("TechNode").parameter_types
    }

    # Assert
    assert by_name["tech"].group is ParameterGroup.BASICS
    assert by_name["node"].group is ParameterGroup.BASICS


def test_no_group_is_given_to_a_name_the_registry_does_not_declare() -> None:
    # Arrange
    declared = set(load_registry().entries)

    # Act
    stale = [
        name
        for name in (
            *GROUP_BY_NAME,
            *PAIRED_INPUTS,
            *(i for v in PAIRED_INPUTS.values() for i in v),
        )
        if name not in declared
    ]

    # Assert
    assert stale == []


def _group_names(group: ParameterGroup) -> list[str]:
    return [p.name for p in _tech().parameter_types if p.group is group]


def test_capacity_inputs_keep_the_approved_order_not_alphabetical() -> None:
    # Act
    names = _group_names(ParameterGroup.CAPACITY)

    # Assert
    assert names[:5] == [
        "cap_method",
        "flow_cap_max",
        "flow_cap",
        "flow_cap_min",
        "flow_cap_max_systemwide",
    ]


def test_basics_follow_the_approved_order() -> None:
    # Act
    names = _group_names(ParameterGroup.BASICS)

    # Assert
    assert names[:4] == ["base_tech", "carrier_in", "carrier_out", "carrier_export"]


def test_unpaired_outputs_close_their_own_group_in_the_approved_order() -> None:
    # Act
    names = _group_names(ParameterGroup.OPERATION)

    # Assert
    assert names[-8:] == [
        "one_way",
        "flow_out",
        "flow_in",
        "capacity_factor",
        "curtailment",
        "total_curtailment",
        "systemwide_capacity_factor",
        "total_generation",
    ]


def test_an_attribute_with_no_group_is_listed_under_operation_naming_the_entry_to_add(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    monkeypatch.delitem(GROUP_BY_NAME, "flow_cap_max")

    # Act
    with caplog.at_level(logging.WARNING, logger="tz_ps_calliope.component_types"):
        tech = next(t for t in build_component_types(load_registry()) if t.name == "Tech")

    # Assert
    groups = {p.name: p.group for p in tech.parameter_types}
    assert groups["flow_cap_max"] is ParameterGroup.OPERATION
    assert groups["flow_cap"] is ParameterGroup.OPERATION
    assert (
        "Tech.flow_cap: no attribute group, so it is listed under Operation; add 'flow_cap_max'"
        in (caplog.text)
    )
