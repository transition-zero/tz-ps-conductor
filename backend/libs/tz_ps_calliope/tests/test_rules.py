from __future__ import annotations

import pytest
from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.rules import list_network_problems
from tz_ps_models import ComponentModel, NetworkModel
from tz_ps_models.errors import InvalidNetworkValuesError

from tz_ps_conductor import Network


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


def test_a_global_math_nested_too_deeply_is_reported_not_raised() -> None:
    network = Network("model", "calliope")
    network.add_component("Global", "global", math="[" * 5000 + "]" * 5000)

    assert _locate(network) == ["Global.global.math"]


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


def _add_custom(network: Network, body: dict[str, object]) -> None:
    network.add_component(CalliopeFramework().build_component(body))


def test_a_custom_input_held_at_two_levels_is_reported() -> None:
    network = Network("model", "calliope")
    _add_custom(
        network, {"component_type": "Global", "name": "global", "unmapped": {"custom_cap": 100.0}}
    )
    _add_custom(
        network,
        {
            "component_type": "Tech",
            "name": "ccgt",
            "base_tech": "supply",
            "unmapped": {"custom_cap": 50.0},
        },
    )

    assert _locate(network) == ["Tech.ccgt.custom_cap"]


def test_a_custom_input_naming_two_dimension_sets_for_one_tech_is_reported() -> None:
    network = Network("model", "calliope")
    network.add_component("Node", "north")
    _add_custom(
        network,
        {
            "component_type": "Tech",
            "name": "ccgt",
            "base_tech": "supply",
            "unmapped": {"custom_cap[carriers=power]": 50.0},
        },
    )
    _add_custom(
        network,
        {
            "component_type": "TechNode",
            "name": "ccgt@north",
            "tech": "ccgt",
            "node": "north",
            "unmapped": {"custom_cap": 40.0},
        },
    )

    assert _locate(network) == ["TechNode.ccgt@north.custom_cap"]


def test_a_custom_tech_input_naming_nodes_is_reported() -> None:
    network = Network("model", "calliope")
    _add_custom(
        network,
        {
            "component_type": "Tech",
            "name": "ccgt",
            "base_tech": "supply",
            "unmapped": {"custom_cap[nodes=north]": 50.0},
        },
    )

    assert _locate(network) == ["Tech.ccgt.custom_cap[nodes=north]"]


_TWO_TIMESTEPS = ["2020-01-01 00:00", "2020-01-01 01:00"]


@pytest.mark.parametrize("weights", [[1.0, 5.0], 5.0], ids=["series", "constant"])
def test_a_timestep_weight_other_than_1_is_refused(weights: float | list[float]) -> None:
    network = Network("model", "calliope")
    network.timesteps = _TWO_TIMESTEPS
    network.add_component("Global", "global", timestep_weights=weights)

    with pytest.raises(InvalidNetworkValuesError) as refused:
        network.validate()

    assert [(problem.location, problem.message) for problem in refused.value.problems] == [
        ("Global.global.timestep_weights", "a Calliope network weighs every timestep 1")
    ]


@pytest.mark.parametrize(
    "attributes",
    [{"timestep_weights": [1.0, 1.0]}, {"timestep_weights": 1.0}, {}],
    ids=["series", "constant", "absent"],
)
def test_timestep_weights_of_1_pass(attributes: dict[str, object]) -> None:
    network = Network("model", "calliope")
    network.timesteps = _TWO_TIMESTEPS
    network.add_component("Global", "global", **attributes)

    assert _locate(network) == []


@pytest.mark.parametrize("weights", ["1", True], ids=["text", "boolean"])
def test_a_generic_global_holding_timestep_weights_of_another_kind_is_reported(
    weights: object,
) -> None:
    model = NetworkModel(name="model", framework_name="calliope")
    model.set_components(
        [
            ComponentModel.model_validate(
                {"component_type": "Global", "name": "global", "timestep_weights": weights}
            )
        ]
    )

    assert [problem.location for problem in list_network_problems(model)] == [
        "Global.global.timestep_weights"
    ]
