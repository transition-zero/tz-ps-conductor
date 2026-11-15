from __future__ import annotations

from collections.abc import Callable

import pytest
from tz_ps_testing.workflow_runs import WIND_MW
from tz_ps_testing.workflow_steps import calculate_component_count
from tz_ps_workflow import (
    All,
    Branch,
    Equal,
    LoopBody,
    LoopInput,
    Not,
    NotEqual,
    Output,
    PassNumber,
    PassReadOutsideLoopTestError,
    Previous,
    PreviousNotRecordedError,
    ReservedNameError,
    StepNotFoundError,
    TypeMismatchError,
    UnsupportedConditionError,
    UnsupportedValueError,
    Var,
    Workflow,
)
from tz_ps_workflow.steps import Scale, calculate, load, solve, update_constraint

_WIND = Output("wind-mw")


def _start_workflow() -> Workflow:
    return (
        Workflow("cut-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("tolerance", float, default=0.01)
        .add_variable("passes", int, default=3)
        .add_variable("carrier", str, default="gas")
        .add_step("load", load, Var("base"))
    )


def _build_body(condition: object) -> LoopBody:
    return (
        LoopBody()
        .add_step("solve", solve)
        .add_step("wind-mw", calculate, Output("solve").network, expression=WIND_MW)
        .add_step("count", calculate_component_count, Output("solve").network, component_type="Bus")
        .set_finished_when(condition, value=Output("solve").network)  # type: ignore[arg-type]
        .add_step("lower", update_constraint, LoopInput(), name="gas-cap", bound=Scale(0.5))
    )


def _add_loop(condition: object) -> Workflow:
    return _start_workflow().add_loop_until("cut-loop", body=_build_body(condition), max_passes=4)


@pytest.mark.parametrize(
    "condition",
    [
        abs(_WIND - Previous(_WIND)) / Previous(_WIND) < Var("tolerance"),
        PassNumber() >= Var("passes"),
        NotEqual(Previous(_WIND), 0.0),
        Not(1.0 / Previous(_WIND) > Var("tolerance")),
        All(_WIND - Previous(_WIND) > 0, PassNumber() > 1),
        Output("count") - PassNumber() >= 0,
    ],
    ids=["relative-change", "pass-number", "not-equal", "not", "all", "int-arithmetic"],
)
def test_a_loop_test_reads_the_pass_number_the_pass_before_and_their_arithmetic(
    condition: object,
) -> None:
    _add_loop(condition)


def test_arithmetic_builds_a_subtraction_a_division_and_an_absolute_value() -> None:
    change = abs(_WIND - Previous(_WIND)) / Previous(_WIND)

    assert change == abs(_WIND - Previous(_WIND)) / Previous(_WIND)
    assert change != abs(Previous(_WIND) - _WIND) / Previous(_WIND)
    assert 2.0 - Var("tolerance") != Var("tolerance") - 2.0


@pytest.mark.parametrize(
    "build",
    [lambda: Previous(Var("tolerance")), lambda: Previous(Previous(_WIND))],  # type: ignore[arg-type]
    ids=["variable", "previous"],
)
def test_previous_refuses_a_reference_that_is_not_a_step_output(
    build: Callable[[], object],
) -> None:
    with pytest.raises(UnsupportedConditionError, match="Previous"):
        build()


def test_a_condition_outside_a_loop_test_refuses_a_read_of_the_pass() -> None:
    condition = PassNumber() > 1
    workflow = _start_workflow().add_step("count", calculate_component_count, component_type="Bus")

    with pytest.raises(PassReadOutsideLoopTestError, match="'if-later'.*PassNumber"):
        workflow.add_condition("if-later", condition, then=Branch(), otherwise=Branch())


def test_a_condition_inside_a_loop_body_refuses_a_read_of_the_pass_before() -> None:
    body = (
        LoopBody()
        .add_step("solve", solve)
        .add_step("wind-mw", calculate, Output("solve").network, expression=WIND_MW)
        .add_condition("if-grown", Previous(_WIND) < _WIND, then=Branch(), otherwise=Branch())
        .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
    )

    with pytest.raises(PassReadOutsideLoopTestError, match=r"'if-grown'.*Previous\(Output"):
        _start_workflow().add_loop_until("cut-loop", body=body, max_passes=4)


def test_a_loop_test_refuses_the_pass_before_of_a_step_that_keeps_no_record() -> None:
    with pytest.raises(PreviousNotRecordedError, match="'count'"):
        _add_loop(Previous(Output("count")) < Output("count"))


def test_a_loop_test_refuses_the_pass_before_of_a_step_outside_its_body() -> None:
    with pytest.raises(StepNotFoundError, match="'load'"):
        _add_loop(Equal(Previous(Output("load").name), "one-bus"))


@pytest.mark.parametrize(
    ("condition", "message"),
    [
        (Var("carrier") - 1 < 0, "arithmetic on str"),
        (abs(Output("solve").is_feasible) < 1, "arithmetic on bool"),
        (Previous(_WIND) - _WIND < "gas", "orders float and str"),
        (Equal(PassNumber(), "one"), "'one', which is not int"),
    ],
    ids=["str-operand", "bool-operand", "order-with-str", "equal-to-str"],
)
def test_a_loop_test_refuses_arithmetic_or_a_comparison_of_another_type(
    condition: object, message: str
) -> None:
    with pytest.raises(TypeMismatchError, match=message):
        _add_loop(condition)


@pytest.mark.parametrize(
    "value",
    [PassNumber(), Previous(_WIND), _WIND - 1.0],
    ids=["pass-number", "previous", "arithmetic"],
)
def test_a_step_refuses_a_read_of_the_pass_or_arithmetic_as_an_argument(value: object) -> None:
    workflow = _start_workflow()

    with pytest.raises(UnsupportedValueError, match="not a plain value"):
        workflow.add_step("count", calculate_component_count, component_type=value)


def test_a_loop_reserves_the_name_of_its_pass_and_of_each_pass_before_that_its_test_reads() -> None:
    with pytest.raises(ReservedNameError, match="'current_pass'"):
        _start_workflow().add_variable("current_pass", float, default=1.0).add_loop_until(
            "cut-loop", body=_build_body(Output("solve").is_feasible), max_passes=4
        )
    with pytest.raises(ReservedNameError, match="'previous_wind_mw'"):
        _start_workflow().add_variable("previous_wind_mw", float, default=1.0).add_loop_until(
            "cut-loop", body=_build_body(Previous(_WIND) > 0.0), max_passes=4
        )


def test_a_loop_test_or_a_condition_that_calls_abs_reserves_the_name_abs() -> None:
    workflow = _start_workflow().add_variable("abs", float, default=1.0)
    test = abs(_WIND - Var("abs")) > 1.0
    condition = abs(Output("count") - Var("abs")) > 1.0

    with pytest.raises(ReservedNameError, match="the built-in abs.*the variable 'abs'"):
        workflow.copy().add_loop_until("cut-loop", body=_build_body(test), max_passes=4)
    counted = workflow.add_step("count", calculate_component_count, component_type="Bus")
    with pytest.raises(ReservedNameError, match="the built-in abs.*the variable 'abs'"):
        counted.add_condition("if-far", condition, then=Branch(), otherwise=Branch())
