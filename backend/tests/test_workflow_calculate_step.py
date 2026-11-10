from __future__ import annotations

import re
from collections.abc import Callable
from typing import Any, Final

import pytest
import tz_ps_pypsa
from tz_ps_models import Framework
from tz_ps_workflow import (
    InvalidExpressionError,
    LoopBody,
    LoopInput,
    NotOneNumberError,
    Output,
    UnsupportedValueError,
    Var,
    Workflow,
)
from tz_ps_workflow.errors import ExpressionGapError
from tz_ps_workflow.steps import Scale, calculate, load, solve, update_constraint

from tz_ps_composer.network import Network

_WIND_MW: Final = 'sum(Generator[carrier="wind"].p_nom)'
_UNREGISTERED_FRAMEWORK: Final = "nowhere"
_STUB_FRAMEWORK: Final = "stub-fw"


def _build_calculation(expression: object, framework: str = "pypsa") -> Workflow:
    return (
        Workflow("calculation")
        .add_network_variable("base", framework=framework)
        .add_variable("text", str, default=_WIND_MW)
        .add_step("load", load, Var("base"))
        .add_step("solve", solve)
        .add_step("wind-mw", calculate, Output("solve").network, expression=expression)
    )


def _build_solved_network() -> Network:
    """A solved network in memory: gas of 150 MW gives 80 then 60 MW, and the solve builds 50
    MW of wind, which gives 20 then 40 MW."""
    network = Network(name="one-bus", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = ["t0", "t1"]
    network.add_component("Bus", "bus")
    network.add_component("Generator", "gas", bus="bus", carrier="gas", p_nom=150.0)
    network.add_component(
        "Generator", "wind", bus="bus", carrier="wind", p_nom_extendable=True, p_max_pu=[0.4, 0.8]
    )
    document: dict[str, Any] = network.model_dump()
    document["status"] = "succeeded"
    document["parameters"] += [
        _build_output("gas", "p_nom_opt", [150.0], "constant"),
        _build_output("wind", "p_nom_opt", [50.0], "constant"),
        _build_output("gas", "p", [80.0, 60.0], "series"),
        _build_output("wind", "p", [20.0, 40.0], "series"),
    ]
    return Network.parse_model(document)


def _build_output(name: str, attribute: str, values: list[float], kind: str) -> dict[str, Any]:
    return {
        "component_type": "Generator",
        "component_name": name,
        "attribute": attribute,
        "value_kind": kind,
        "values": values,
    }


def test_add_step_refuses_an_expression_with_a_syntax_error_and_names_its_position() -> None:
    # Act and assert
    with pytest.raises(InvalidExpressionError, match="syntax error at position 19"):
        _build_calculation("sum(Generator.p_nom")


@pytest.mark.parametrize(
    ("expression", "dimensions"),
    [
        ('Generator["gas"].p', "each timestep"),
        ("Generator.p_nom", "each component"),
        ("Generator.p", "each component and each timestep"),
    ],
    ids=["over-time", "over-components", "over-both"],
)
def test_add_step_refuses_an_expression_that_gives_more_than_one_number(
    expression: str, dimensions: str
) -> None:
    # Act and assert
    with pytest.raises(NotOneNumberError, match=f"one value for {dimensions} on pypsa"):
        _build_calculation(expression)


def test_add_step_refuses_an_expression_that_names_an_unknown_attribute() -> None:
    # Act and assert
    with pytest.raises(
        InvalidExpressionError, match=r"`Generator\.p_nmo` is not a quantity a constraint can use"
    ):
        _build_calculation("sum(Generator.p_nmo)")


@pytest.mark.parametrize(
    ("expression", "message"),
    [
        ('sum(Generator[carier="gas"].p)', "Generator cannot be filtered by `carier`"),
        ("sum(Generator[p_max_pu > 0.5].p_nom)", "`p_max_pu` can hold a value per timestep"),
    ],
    ids=["unknown-key", "key-held-per-timestep"],
)
def test_add_step_refuses_a_filter_that_the_framework_refuses(
    expression: str, message: str
) -> None:
    # Act and assert
    with pytest.raises(
        InvalidExpressionError, match=re.escape(f"is refused on pypsa at position 14: {message}")
    ):
        _build_calculation(expression)


@pytest.mark.parametrize(
    "expression",
    [_WIND_MW, "sum(Generator.p * Generator.p_max_pu) / sum(Generator.p)", "objective()"],
    ids=["one-sum", "aligned-by-name", "objective"],
)
def test_add_step_takes_an_expression_that_gives_one_number(expression: str) -> None:
    # Act
    workflow = _build_calculation(expression)

    # Assert
    assert workflow.list_network_frameworks("wind-mw") == [("net", "pypsa")]


def test_add_step_refuses_a_variable_in_place_of_the_expression() -> None:
    # Act and assert
    with pytest.raises(UnsupportedValueError, match="'expression'"):
        _build_calculation(Var("text"))


def test_a_loop_refuses_a_calculate_step_in_its_body_that_names_an_unknown_attribute() -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("solve", solve)
        .add_step("wind-mw", calculate, Output("solve").network, expression="sum(Generator.p_nmo)")
        .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
        .add_step("lower", update_constraint, LoopInput(), name="gas-cap", bound=Scale(0.5))
    )
    workflow = (
        Workflow("calculation")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
    )

    # Act and assert
    with pytest.raises(InvalidExpressionError, match="p_nmo"):
        workflow.add_loop_until("cut-loop", max_passes=3, body=body)


@pytest.fixture(params=["unregistered", "registered-with-no-calculation"])
def framework_with_no_check(
    request: pytest.FixtureRequest, register_stub_framework: Callable[[str], Framework]
) -> str:
    if request.param == "unregistered":
        return _UNREGISTERED_FRAMEWORK
    register_stub_framework(_STUB_FRAMEWORK)
    return _STUB_FRAMEWORK


def test_add_step_takes_any_name_on_a_framework_that_it_cannot_check(
    framework_with_no_check: str,
) -> None:
    # Act
    workflow = _build_calculation("Generator.p_nmo", framework=framework_with_no_check)

    # Assert
    assert workflow.list_network_frameworks("wind-mw") == [("net", framework_with_no_check)]


def test_add_step_refuses_a_syntax_error_on_a_framework_that_it_cannot_check(
    framework_with_no_check: str,
) -> None:
    # Act and assert
    with pytest.raises(InvalidExpressionError, match="syntax error"):
        _build_calculation("sum(Generator.p_nom", framework=framework_with_no_check)


@pytest.mark.parametrize(
    ("expression", "number"),
    [(_WIND_MW, 50.0), ('sum(Generator[carrier="gas"].p) / sum(Generator.p)', 0.7)],
    ids=["one-sum", "a-share"],
)
def test_calculate_gives_the_one_number_of_its_expression(expression: str, number: float) -> None:
    # Act
    calculated = calculate(_build_solved_network(), expression)

    # Assert
    assert calculated == pytest.approx(number)


def test_calculate_refuses_a_gap_and_names_the_expression() -> None:
    # Act and assert
    with pytest.raises(ExpressionGapError, match=r"'Generator\[\"coal\"\]\.p_nom' gives no value"):
        calculate(_build_solved_network(), 'Generator["coal"].p_nom')


def test_calculate_refuses_a_division_by_zero_as_a_gap_and_names_its_position() -> None:
    # Arrange
    expression = '1 / sum(Generator[carrier="coal"].p_nom)'

    # Act and assert
    with pytest.raises(ExpressionGapError, match="divides by zero at position 2"):
        calculate(_build_solved_network(), expression)


def test_calculate_refuses_names_that_share_no_component_on_its_network() -> None:
    # Arrange
    expression = 'sum(Generator[carrier="gas"].p_nom * Generator[carrier="wind"].p_nom)'

    # Act and assert
    with pytest.raises(InvalidExpressionError, match="share no component"):
        calculate(_build_solved_network(), expression)


@pytest.mark.parametrize(
    ("expression", "error_type"),
    [
        ("sum(Generator.p_nom", InvalidExpressionError),
        ("sum(Generator.p_nmo)", InvalidExpressionError),
        ('sum(Generator[carier="gas"].p)', InvalidExpressionError),
        ("Generator.p", NotOneNumberError),
    ],
    ids=["syntax", "unknown-attribute", "unknown-filter-key", "more-than-one-number"],
)
def test_calculate_called_with_no_id_checks_its_expression_as_add_step_does(
    expression: str, error_type: type[Exception]
) -> None:
    # Act and assert
    with pytest.raises(error_type, match=re.escape(f"the expression {expression!r}")):
        calculate(_build_solved_network(), expression)
