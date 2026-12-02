from __future__ import annotations

import re

import pytest
from pydantic import ValidationError
from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.component_types import DERIVED_INPUTS, NODE_ONLY_INPUTS, TECH_ONLY_INPUTS
from tz_ps_calliope.registry import load_registry
from tz_ps_calliope.registry.field_names import DISPLAY_NAMES
from tz_ps_models import ComponentType, SeriesSupport, TypeGlyph, TypeVisibility
from tz_ps_testing.type_sections import list_section_problems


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


def test_nodes_techs_and_tech_nodes_are_always_listed_and_globals_only_on_expand() -> None:
    # Act
    displays = {
        t.url_token: (t.display.glyph, t.display.rank, t.display.visibility)
        for t in CalliopeFramework().component_types
    }

    # Assert
    assert displays == {
        "nodes": (TypeGlyph.NODE, 10, TypeVisibility.ALWAYS),
        "techs": (TypeGlyph.TECHNOLOGY, 20, TypeVisibility.ALWAYS),
        "tech_nodes": (TypeGlyph.TECHNOLOGY, 30, TypeVisibility.ALWAYS),
        "globals": (TypeGlyph.CONSTRAINT, 40, TypeVisibility.ON_EXPAND),
    }


def test_every_level_exception_names_a_registry_entry() -> None:
    named = DERIVED_INPUTS | NODE_ONLY_INPUTS | TECH_ONLY_INPUTS

    assert sorted(named - load_registry().entries.keys()) == []


def test_every_curated_display_name_names_a_registry_entry() -> None:
    assert sorted(DISPLAY_NAMES.keys() - load_registry().entries.keys()) == []


def test_no_two_fields_of_a_type_share_a_display_name() -> None:
    shared = {
        (component_type.name, parameter_type.display_name)
        for component_type in _types().values()
        for parameter_type in component_type.parameter_types
        if [sibling.display_name for sibling in component_type.parameter_types].count(
            parameter_type.display_name
        )
        > 1
    }

    assert sorted(shared) == []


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


def test_each_section_carries_one_rank_and_each_parent_sits_in_its_childs_section() -> None:
    # Act
    problems = list_section_problems(CalliopeFramework().component_types)

    # Assert
    assert problems == []
