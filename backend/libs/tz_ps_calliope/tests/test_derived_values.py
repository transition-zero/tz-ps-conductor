from __future__ import annotations

import pytest
from tz_ps_calliope import CalliopeFramework
from tz_ps_models import DerivedValue, ProblemSeverity

from tz_ps_conductor import Network


@pytest.mark.parametrize(
    ("expression", "message"),
    [
        (
            "sum(Tech.cost_flow_cap)",
            "`Tech.cost_flow_cap` is held for each of its costs, which a derived value "
            "can't read yet.",
        ),
        (
            "sum(TechNode.cost_flow_cap)",
            "`TechNode.cost_flow_cap` is held for each of its costs, which a derived value "
            "can't read yet.",
        ),
        (
            "sum(TechNode.flow_cap_max)",
            "`TechNode.flow_cap_max` is held for each of its carriers, which a derived value "
            "can't read yet.",
        ),
    ],
)
def test_an_input_held_for_each_label_is_refused(expression: str, message: str) -> None:
    # Arrange
    network = Network("model", "calliope")
    network.add_component("Node", "region1")
    network.add_component(
        "Tech",
        "ccgt",
        base_tech="supply",
        **{"carrier_out[carriers=power]": True, "cost_flow_cap[costs=monetary]": 10.0},
    )
    network.add_component(
        "TechNode",
        "ccgt@region1",
        tech="ccgt",
        node="region1",
        **{"flow_cap_max[carriers=power]": 100.0},
    )

    # Act
    problems = CalliopeFramework().list_derived_value_problems(
        network.model, [DerivedValue(name="x", expression=expression)]
    )

    # Assert
    assert [(problem.message, problem.severity) for problem in problems] == [
        (message, ProblemSeverity.ERROR)
    ]


def test_an_input_held_once_is_not_refused() -> None:
    # Arrange
    network = Network("model", "calliope")
    network.add_component("Tech", "ccgt", base_tech="supply", lifetime=25.0)

    # Act
    problems = CalliopeFramework().list_derived_value_problems(
        network.model, [DerivedValue(name="x", expression="sum(Tech.lifetime)")]
    )

    # Assert
    assert problems == []
