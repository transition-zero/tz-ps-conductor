from __future__ import annotations

from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.rules import list_network_problems
from tz_ps_models import ComponentModel, NetworkModel

from tz_ps_composer import Network


def _locate(network: Network) -> list[str]:
    return [problem.location for problem in list_network_problems(network.model)]


def test_a_dimension_the_global_math_declares_may_be_named() -> None:
    network = Network("model", "calliope")
    network.add_component("Global", "global", math="seasons:\n  dimensions:\n    season: {}\n")
    network.add_component(
        "Tech", "ccgt", base_tech="supply", **{"flow_cap_max[season=winter]": 10.0}
    )
    network.add_component("Tech", "wind", base_tech="supply", **{"flow_cap_max[zone=north]": 10.0})

    assert _locate(network) == ["Tech.wind.flow_cap_max[zone=north]"]


def test_an_unmapped_value_naming_an_undeclared_dimension_is_reported() -> None:
    network = Network("model", "calliope")
    tech = CalliopeFramework().build_component(
        {
            "component_type": "Tech",
            "name": "ccgt",
            "base_tech": "supply",
            "unmapped": {"my_cost[zone=north]": 1.0},
        }
    )
    network.add_component(tech)

    assert _locate(network) == ["Tech.ccgt.my_cost[zone=north]"]


def test_a_generic_component_holding_any_kind_raises_nothing() -> None:
    # A component that failed to build its class is a generic ComponentModel, which holds
    # whatever was stored, and the rules run inside every save.
    model = NetworkModel(name="model", framework_name="calliope")
    held: list[dict[str, object]] = [
        {"component_type": "Global", "name": "global", "math": 7},
        {"component_type": "Tech", "name": "t", "base_tech": 3, "link_from": 5},
        {"component_type": "TechNode", "name": "t@n", "tech": None, "node": 2.0},
        {"component_type": "Node", "name": "n", "flow_cap_max[": 1.0},
    ]
    model.set_components([ComponentModel.model_validate(body) for body in held])

    assert sorted(problem.location for problem in list_network_problems(model)) == [
        "Global.global.math",
        "Tech.t.link_from",
    ]
