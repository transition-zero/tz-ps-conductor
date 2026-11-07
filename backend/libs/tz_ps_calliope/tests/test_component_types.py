from __future__ import annotations

import re

import pytest
from pydantic import ValidationError
from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.component_types import DERIVED_INPUTS, NODE_ONLY_INPUTS, TECH_ONLY_INPUTS
from tz_ps_calliope.registry import load_registry
from tz_ps_models import ComponentType, ParameterGroup, SeriesSupport


def _types() -> dict[str, ComponentType]:
    return {
        component_type.name: component_type
        for component_type in CalliopeFramework().component_types
    }


def _declares(component_type: ComponentType, attribute: str) -> bool:
    return any(parameter.name == attribute for parameter in component_type.parameter_types)


def test_unmapped_refuses_a_non_scalar_value() -> None:
    with pytest.raises(ValidationError) as refused:
        CalliopeFramework().build_component(
            {
                "component_type": "Tech",
                "name": "ccgt",
                "base_tech": "supply",
                "unmapped": {"color": ["red", "blue"]},
            }
        )

    assert {error["loc"][:2] for error in refused.value.errors()} == {("unmapped", "color")}


def test_the_four_types_are_listed_in_url_token_order() -> None:
    listed = [(t.name, t.url_token) for t in CalliopeFramework().component_types]

    assert listed == [
        ("Global", "globals"),
        ("Node", "nodes"),
        ("TechNode", "tech_nodes"),
        ("Tech", "techs"),
    ]


def test_every_level_exception_names_a_registry_entry() -> None:
    named = DERIVED_INPUTS | NODE_ONLY_INPUTS | TECH_ONLY_INPUTS

    assert sorted(named - load_registry().entries.keys()) == []


@pytest.mark.parametrize(
    ("attribute", "holders"),
    [
        ("base_tech", {"Tech"}),
        ("carrier_out", {"Tech"}),
        ("link_to", {"Tech"}),
        ("latitude", {"Node"}),
        ("active", set()),
        ("flow_cap_max", {"Global", "Node", "Tech", "TechNode"}),
        ("cap_method", {"Global", "Node", "Tech", "TechNode"}),
        ("mode", {"Global"}),
        ("tech", {"TechNode"}),
        ("flow_cap", {"Tech", "TechNode"}),
        ("unmet_demand", {"Node"}),
        ("systemwide_capacity_factor", {"Tech"}),
        ("total_levelised_cost", set()),
    ],
)
def test_each_name_is_declared_at_its_levels(attribute: str, holders: set[str]) -> None:
    declaring = {
        name for name, component_type in _types().items() if _declares(component_type, attribute)
    }

    assert declaring == holders


def test_an_output_over_timesteps_requires_a_series_and_an_input_follows_the_registry() -> None:
    tech_node = _types()["TechNode"]

    flow_out = tech_node.find_parameter_type("flow_out")
    flow_cap = tech_node.find_parameter_type("flow_cap")
    source_use_max = tech_node.find_parameter_type("source_use_max")
    flow_cap_max = tech_node.find_parameter_type("flow_cap_max")

    assert flow_out is not None and flow_out.is_output_field
    assert flow_out.series_support is SeriesSupport.REQUIRED
    assert flow_cap is not None and flow_cap.series_support is SeriesSupport.NONE
    assert source_use_max is not None and source_use_max.series_support is SeriesSupport.OPTIONAL
    assert flow_cap_max is not None and flow_cap_max.series_support is SeriesSupport.NONE


@pytest.mark.parametrize(
    ("attribute", "family"),
    [
        ("cost_flow_cap[costs=monetary]", "cost_flow_cap"),
        ("carrier_out[carriers=power]", "carrier_out"),
        ("flow_out[carriers=power]", "flow_out"),
        ("cost_flow_cap[]", None),
        ("cost_flow_cap", None),
        ("cost_flow_cap[costs=monetary]\n", None),
        ("base_tech[carriers=power]", None),
    ],
)
def test_a_family_pattern_matches_a_bracketed_member_in_full(
    attribute: str, family: str | None
) -> None:
    tech = _types()["Tech"]

    matched = [
        candidate.name
        for candidate in tech.port_families
        if re.fullmatch(candidate.pattern, attribute)
    ]

    assert matched == ([] if family is None else [family])


def test_every_attribute_of_every_type_has_a_group() -> None:
    ungrouped = [
        (component_type.name, parameter.name)
        for component_type in _types().values()
        for parameter in component_type.parameter_types
        if parameter.group is None
    ]

    assert ungrouped == []


@pytest.mark.parametrize("type_name", ["Global", "Node", "TechNode", "Tech"])
def test_inputs_come_in_group_order(type_name: str) -> None:
    order = list(ParameterGroup)

    groups = [
        order.index(parameter.group)
        for parameter in _types()[type_name].parameter_types
        if parameter.group is not None and not parameter.is_output_field
    ]

    assert groups == sorted(groups)


@pytest.mark.parametrize(
    ("attribute", "group"),
    [
        ("one_way", ParameterGroup.OPERATION),
        ("force_async_flow", ParameterGroup.UNIT_COMMITMENT),
        ("storage_cap", ParameterGroup.CAPACITY),
        ("capacity_factor", ParameterGroup.OPERATION),
        ("available_flow_cap", ParameterGroup.UNIT_COMMITMENT),
    ],
)
def test_an_attribute_takes_the_approved_group(attribute: str, group: ParameterGroup) -> None:
    parameter = _types()["Tech"].find_parameter_type(attribute)

    assert parameter is not None and parameter.group is group


@pytest.mark.parametrize(
    ("output", "after"),
    [
        ("flow_cap", "flow_cap_max"),
        ("cost_investment_flow_cap", "cost_flow_cap"),
    ],
)
def test_a_paired_output_comes_straight_after_its_input(output: str, after: str) -> None:
    names = [parameter.name for parameter in _types()["Tech"].parameter_types]
    parameter = _types()["Tech"].find_parameter_type(output)

    assert names[names.index(after) + 1] == output
    assert parameter is not None and parameter.paired_input == after
