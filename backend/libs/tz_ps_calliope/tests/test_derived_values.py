from __future__ import annotations

import pytest
from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope._constants import FRAMEWORK_NAME
from tz_ps_expressions import list_derived_form_problems, parse_derived_value
from tz_ps_models import DerivedValue, ProblemSeverity
from tz_ps_models.expressions import ExpressionProblem

from tz_ps_conductor import Network
from tz_ps_conductor.expression_checks import list_derived_value_problems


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
    problems = list_derived_value_problems(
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
    problems = list_derived_value_problems(
        network.model, [DerivedValue(name="x", expression="sum(Tech.lifetime)")]
    )

    # Assert
    assert problems == []


@pytest.mark.parametrize(
    ("expression", "message"),
    [
        (
            'sum(Tech[carrier="power"].lifetime)',
            "A derived value can filter Tech by `name`, `techs`, `nodes` only, not by `carrier`.",
        ),
        (
            "sum(TechNode.flow_out)",
            "`TechNode.flow_out` is held for each of its carriers, which a derived value can't "
            "read yet.",
        ),
    ],
    ids=["unknown-key", "output-held-for-each-label"],
)
def test_the_check_refuses_what_the_text_gets_wrong_with_no_network(
    expression: str, message: str
) -> None:
    # Act
    problems = _list_problems_without_a_network(expression)

    # Assert
    assert [problem.message for problem in problems] == [message]


def test_the_check_takes_an_input_whose_labels_only_a_network_holds() -> None:
    # Act
    problems = _list_problems_without_a_network("sum(TechNode.flow_cap_max)")

    # Assert
    assert problems == []


def _list_problems_without_a_network(expression: str) -> list[ExpressionProblem]:
    """A lookup with no network reads Calliope's registry alone."""
    lookup = CalliopeFramework().find_value_lookup(None)
    return list_derived_form_problems(parse_derived_value(expression), lookup, FRAMEWORK_NAME)
