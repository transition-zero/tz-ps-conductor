from __future__ import annotations

import types
from collections.abc import Callable

import pytest
from tz_ps_testing.workflow_steps import (
    build_unchanged_network,
    calculate_component_count,
    is_converged,
    set_fuel_cost,
)
from tz_ps_workflow import (
    Branch,
    DuplicateStepError,
    DuplicateStopConditionError,
    InvalidPassLimitError,
    LoopBody,
    LoopInput,
    LoopInputOutsideLoopError,
    MissingArgumentError,
    MissingStopConditionError,
    NotAStepError,
    OnLimit,
    Output,
    ReservedNameError,
    StepNotFoundError,
    TypeMismatchError,
    UnsupportedConditionError,
    UnsupportedLoopTypeError,
    UnsupportedValueError,
    Var,
    Workflow,
)
from tz_ps_workflow.steps import (
    Add,
    ComponentId,
    OnInfeasible,
    Set,
    check_predicate,
    load,
    save,
    solve,
    update_component,
)

_LITERAL_STEPS = """\
from typing import Literal

from tz_ps_conductor import Network
from tz_ps_workflow import step


@step(name="literal.pick", version=1)
def pick(net: Network) -> Literal["gas", "coal"]:
    return "gas"
"""


def _start_workflow() -> Workflow:
    return (
        Workflow("raise-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("step_mw", float, default=20.0)
        .add_variable("max_passes", int, default=10)
        .add_step("load", load, Var("base"))
        .add_step(
            "check-gas",
            check_predicate,
            has_component=ComponentId(component_type="Generator", name="gas"),
        )
    )


def _build_raise() -> LoopBody:
    return LoopBody().add_step(
        "raise", update_component, LoopInput(), "Generator", "gas", p_nom=Add(Var("step_mw"))
    )


def _build_body() -> LoopBody:
    return (
        LoopBody()
        .add_step("solve", solve, on_infeasible=OnInfeasible.CONTINUE)
        .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
        .add_step(
            "raise", update_component, LoopInput(), "Generator", "gas", p_nom=Add(Var("step_mw"))
        )
    )


def _add_loop(workflow: Workflow, body: LoopBody, on_limit: OnLimit = OnLimit.STOP) -> Workflow:
    return workflow.add_loop_until(
        "raise-loop", body=body, max_passes=Var("max_passes"), on_limit=on_limit
    )


def test_add_loop_until_refuses_a_body_with_no_stop_condition() -> None:
    with pytest.raises(MissingStopConditionError, match="'raise-loop'"):
        _add_loop(_start_workflow(), _build_raise())


def test_add_loop_until_refuses_a_body_with_two_stop_conditions() -> None:
    body = _build_body().set_finished_when(Var("step_mw") > 100.0, value=LoopInput())

    with pytest.raises(DuplicateStopConditionError, match="'raise-loop'"):
        _add_loop(_start_workflow(), body)


def test_on_limit_continue_gives_the_loop_output_the_type_loop_result() -> None:
    workflow = _add_loop(_start_workflow(), _build_body(), OnLimit.CONTINUE)

    with pytest.raises(TypeMismatchError, match="'save'.*'net'.*LoopResult"):
        workflow.copy().add_step("save", save, as_new_version_of=Var("base"))
    workflow.add_step("is-converged", is_converged, Output("raise-loop"))
    workflow.add_step("save", save, Output("raise-loop").value, as_new_version_of=Var("base"))
    workflow.add_condition(
        "if-converged", Output("raise-loop").is_converged, then=Branch(), otherwise=Branch()
    )


def test_on_limit_stop_gives_the_loop_output_the_type_of_its_input() -> None:
    workflow = _add_loop(_start_workflow(), _build_body())

    with pytest.raises(TypeMismatchError, match="'is-converged'.*'result'.*Network"):
        workflow.copy().add_step("is-converged", is_converged, Output("raise-loop"))
    workflow.add_step("save", save, as_new_version_of=Var("base"))


def test_the_first_step_of_a_body_reads_the_input_of_the_loop() -> None:
    workflow = _start_workflow().add_step(
        "count", calculate_component_count, component_type="Generator"
    )

    with pytest.raises(TypeMismatchError, match="'solve'.*'net'.*int"):
        _add_loop(workflow, _build_body())


def test_a_loop_in_a_body_starts_from_the_step_before_it() -> None:
    inner = (
        LoopBody()
        .add_step("cheaper", set_fuel_cost, carrier="gas", cost_per_mwh=1.0)
        .set_finished_when(Var("step_mw") > 1.0, value=LoopInput())
    )
    outer = (
        LoopBody()
        .add_step("solve", solve)
        .add_loop_until("inner", body=inner, max_passes=3)
        .set_finished_when(Var("step_mw") > 1.0, value=LoopInput())
    )

    with pytest.raises(TypeMismatchError, match="'cheaper'.*'net'.*SolveResult"):
        _add_loop(_start_workflow(), outer)


def test_a_loop_first_in_a_branch_starts_from_the_step_before_the_condition() -> None:
    workflow = _start_workflow().add_step(
        "count", calculate_component_count, component_type="Generator"
    )
    then = Branch().add_loop_until("raise-loop", body=_build_body(), max_passes=3)

    with pytest.raises(TypeMismatchError, match="'solve'.*'net'.*int"):
        workflow.add_condition("if-low", Var("step_mw") < 5.0, then=then, otherwise=Branch())


def test_a_loop_in_a_branch_gives_the_output_of_its_branch() -> None:
    then = Branch().add_loop_until("raise-loop", body=_build_body(), max_passes=3)

    (
        _start_workflow()
        .add_condition("if-low", Var("step_mw") < 5.0, then=then, otherwise=Branch())
        .add_step("save", save, as_new_version_of=Var("base"))
    )


@pytest.mark.parametrize("place", ["workflow", "branch"])
def test_loop_input_outside_a_loop_body_is_refused(place: str) -> None:
    workflow = _start_workflow()

    with pytest.raises(LoopInputOutsideLoopError, match="'cheaper'"):
        if place == "workflow":
            workflow.add_step(
                "cheaper", set_fuel_cost, LoopInput(), carrier="gas", cost_per_mwh=1.0
            )
        else:
            branch = Branch().add_step(
                "cheaper", set_fuel_cost, LoopInput(), carrier="gas", cost_per_mwh=1.0
            )
            workflow.add_condition("if-low", Var("step_mw") < 5.0, then=branch, otherwise=Branch())


def test_add_loop_until_refuses_a_stop_value_of_another_type_than_its_input() -> None:
    body = (
        LoopBody()
        .add_step("solve", solve)
        .set_finished_when(Output("solve").is_feasible, value=Output("solve"))
        .add_step("raise", update_component, LoopInput(), "Generator", "gas", p_nom=Set(1.0))
    )

    with pytest.raises(TypeMismatchError, match="'raise-loop'.*SolveResult.*Network"):
        _add_loop(_start_workflow(), body)


def test_add_loop_until_refuses_a_last_step_that_does_not_give_the_type_of_its_input() -> None:
    body = _build_body().add_step("count", calculate_component_count, LoopInput(), "Generator")

    with pytest.raises(TypeMismatchError, match="'raise-loop'.*int.*Network"):
        _add_loop(_start_workflow(), body)


def test_add_loop_until_refuses_a_stop_condition_that_is_not_a_bool() -> None:
    body = _build_raise().set_finished_when(Var("step_mw"), value=LoopInput())

    with pytest.raises(TypeMismatchError, match="'raise-loop'.*float.*bool"):
        _add_loop(_start_workflow(), body)


def test_set_finished_when_refuses_a_value_that_is_not_a_condition() -> None:
    with pytest.raises(UnsupportedConditionError, match="set_finished_when"):
        LoopBody().set_finished_when(1.0, value=LoopInput())  # type: ignore[arg-type]


def test_set_finished_when_refuses_a_stop_value_that_is_not_a_plain_value() -> None:
    with pytest.raises(UnsupportedValueError, match="set_finished_when"):
        LoopBody().set_finished_when(Var("step_mw") > 1.0, value={1, 2})


def test_a_step_in_a_body_cannot_read_a_step_outside_the_loop() -> None:
    body = _build_body().add_step(
        "cheaper", set_fuel_cost, Output("load"), carrier="gas", cost_per_mwh=1.0
    )

    with pytest.raises(StepNotFoundError, match="'load'.*only its own steps"):
        _add_loop(_start_workflow(), body)


def test_a_step_after_a_loop_cannot_read_a_step_inside_it() -> None:
    workflow = _add_loop(_start_workflow(), _build_body())

    with pytest.raises(StepNotFoundError, match="'solve'"):
        workflow.add_step("save", save, Output("solve").network, as_new_version_of=Var("base"))


@pytest.mark.parametrize(
    ("max_passes", "error"),
    [
        (Var("step_mw"), TypeMismatchError),
        (10.0, TypeMismatchError),
        ("10", TypeMismatchError),
        ({10}, UnsupportedValueError),
    ],
    ids=["float-variable", "float", "str", "set"],
)
def test_add_loop_until_refuses_a_pass_limit_that_is_not_an_int(
    max_passes: object, error: type[Exception]
) -> None:
    with pytest.raises(error, match="'raise-loop'"):
        _start_workflow().add_loop_until(
            "raise-loop",
            body=_build_body(),
            max_passes=max_passes,  # type: ignore[arg-type]
        )


@pytest.mark.parametrize("max_passes", [0, -1])
def test_add_loop_until_refuses_a_pass_limit_below_one(max_passes: int) -> None:
    with pytest.raises(InvalidPassLimitError, match="'raise-loop'"):
        _start_workflow().add_loop_until("raise-loop", body=_build_body(), max_passes=max_passes)


def test_add_loop_until_refuses_a_loop_with_no_step_before_it() -> None:
    workflow = Workflow("first").add_variable("step_mw", float, default=20.0)

    with pytest.raises(MissingArgumentError, match="'raise-loop'"):
        workflow.add_loop_until("raise-loop", body=_build_body(), max_passes=3)


def test_add_loop_until_refuses_a_type_that_the_generated_module_cannot_name(
    build_step_module: Callable[[str, str], types.ModuleType],
) -> None:
    literal = build_step_module("literal_steps", _LITERAL_STEPS)
    workflow = _start_workflow().add_step("pick", literal.pick)
    body = LoopBody().set_finished_when(Var("step_mw") > 1.0, value=LoopInput())

    with pytest.raises(UnsupportedLoopTypeError, match="'raise-loop'.*Literal"):
        _add_loop(workflow, body)


@pytest.mark.parametrize("variable", ["raise_loop_pass", "loop_input", "loop_until"])
def test_a_loop_reserves_the_names_that_its_module_holds(variable: str) -> None:
    workflow = _start_workflow().add_variable(variable, float, default=1.0)

    with pytest.raises(ReservedNameError, match=repr(variable)):
        _add_loop(workflow, _build_body())


@pytest.mark.parametrize("step_id", ["recorded", "output"])
def test_a_loop_body_step_may_not_take_a_name_a_pass_keeps_its_objects_under(step_id: str) -> None:
    # Arrange
    body = LoopBody().add_step(
        step_id, update_component, LoopInput(), "Generator", "gas", p_nom=Add(Var("step_mw"))
    )
    body.set_finished_when(Var("step_mw") > 1.0, value=LoopInput())

    # Act
    with pytest.raises(ReservedNameError) as refusal:
        _add_loop(_start_workflow(), body)
    _start_workflow().add_step(
        step_id, update_component, Output("load"), "Generator", "gas", p_nom=Add(Var("step_mw"))
    )

    # Assert
    assert refusal.value.step_id == step_id


def test_a_step_in_a_branch_of_a_loop_body_may_not_take_a_name_a_pass_keeps_its_objects_under() -> (
    None
):
    # Arrange
    then = Branch().add_step(
        "recorded", update_component, Output("load"), "Generator", "gas", p_nom=Add(Var("step_mw"))
    )
    otherwise = Branch().add_step(
        "keep", update_component, Output("load"), "Generator", "gas", p_nom=Add(Var("step_mw"))
    )
    body = (
        LoopBody()
        .add_condition("choose", Var("step_mw") > 1.0, then=then, otherwise=otherwise)
        .set_finished_when(Var("step_mw") > 1.0, value=LoopInput())
    )

    # Act
    with pytest.raises(ReservedNameError) as refusal:
        _add_loop(_start_workflow(), body)

    # Assert
    assert refusal.value.step_id == "recorded"


@pytest.mark.parametrize("variable", ["start", "max_passes", "on_limit", "id"])
def test_a_variable_that_a_body_reads_must_not_take_a_keyword_of_loop_until(
    variable: str,
) -> None:
    workflow = (
        Workflow("raise-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable(variable, float, default=1.0)
        .add_step("load", load, Var("base"))
    )
    body = (
        LoopBody()
        .add_step(
            "raise", update_component, LoopInput(), "Generator", "gas", p_nom=Add(Var(variable))
        )
        .set_finished_when(Var(variable) > 1.0, value=LoopInput())
    )

    with pytest.raises(ReservedNameError, match=repr(variable)):
        workflow.add_loop_until("raise-loop", body=body, max_passes=3)


@pytest.mark.parametrize(
    ("loop_id", "body"),
    [
        ("load", _build_body()),
        ("raise-loop", _build_body().add_step("load", load, Var("base"))),
    ],
    ids=["loop", "step-in-the-body"],
)
def test_add_loop_until_refuses_an_id_that_the_workflow_already_holds(
    loop_id: str, body: LoopBody
) -> None:
    with pytest.raises(DuplicateStepError, match="'load'"):
        _start_workflow().add_loop_until(loop_id, body=body, max_passes=3)


def test_a_body_refuses_a_function_with_no_step_decorator_at_once() -> None:
    with pytest.raises(NotAStepError, match="'build_unchanged_network'"):
        LoopBody().add_step("plain", build_unchanged_network)
