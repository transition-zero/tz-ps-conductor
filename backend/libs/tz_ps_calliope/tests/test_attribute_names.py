from __future__ import annotations

import pytest
from tz_ps_calliope.attribute_names import (
    AttributeName,
    AttributeNameError,
    build_attribute_name,
    parse_attribute_name,
    sort_dimensions,
)

from tz_ps_conductor import InvalidComponentAttributesError, Network


@pytest.mark.parametrize(
    ("name", "reason"),
    [
        ("cost_flow_cap[costs=monetary,costs=carbon]", "repeats the dimension 'costs'"),
        ("flow_out[]", "empty brackets"),
        ("flow_out[=power]", "an empty dimension"),
        ("flow_out[carriers=]", "an empty label"),
        ("flow_out[carriers=a=b]", "'=' in the label"),
        ("flow_out[carriers=power hv]", "whitespace in the label"),
    ],
)
def test_the_grammar_refuses_a_malformed_name(name: str, reason: str) -> None:
    with pytest.raises(AttributeNameError, match=reason):
        parse_attribute_name(name)


@pytest.mark.parametrize(
    ("name", "label"),
    [
        ("flow_out[carriers=power-hv]", "power-hv"),
        ("flow_out[carriers=power.hv]", "power.hv"),
        ("flow_out[carriers=2power]", "2power"),
    ],
)
def test_the_grammar_accepts_calliope_labels(name: str, label: str) -> None:
    assert parse_attribute_name(name) == AttributeName("flow_out", (("carriers", label),))


@pytest.mark.parametrize(
    ("written", "canonical"),
    [
        (
            "flow_cap_max[costs=monetary,carriers=power]",
            "flow_cap_max[carriers=power,costs=monetary]",
        ),
        ("flow_cap_max[zone=a,carriers=power]", "flow_cap_max[carriers=power,zone=a]"),
        (
            "flow_cap_max[carriers=power,zone=a,area=b]",
            "flow_cap_max[carriers=power,area=b,zone=a]",
        ),
    ],
)
def test_non_canonical_order_is_refused(written: str, canonical: str) -> None:
    network = Network("model", "calliope")

    with pytest.raises(InvalidComponentAttributesError) as refused:
        network.add_component("Tech", "ccgt", base_tech="supply", **{written: 1.0})

    assert [failure.attribute for failure in refused.value.failures] == [written]
    assert f'"{canonical}"' in refused.value.failures[0].message
    assert network.find_component("Global", "global") is None


def test_the_canonical_spelling_sorts_custom_dimensions_after_calliopes() -> None:
    assert sort_dimensions(["zone", "techs", "area", "carriers"]) == [
        "carriers",
        "techs",
        "area",
        "zone",
    ]
    assert build_attribute_name("flow_cap_max", {"zone": "a", "carriers": "power"}) == (
        "flow_cap_max[carriers=power,zone=a]"
    )
