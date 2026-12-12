from __future__ import annotations

import importlib
from collections.abc import Callable

import pytest
from tz_ps_workflow import Branch, LoopBody, Output, Var, Workflow, WorkflowError
from tz_ps_workflow.steps import (
    calculate,
    check_predicate,
    load,
    solve,
    update_component,
)


def _build_loaded_workflow() -> Workflow:
    return (
        Workflow("raise-gas")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
    )


def _find_place(refusal: pytest.ExceptionInfo[WorkflowError]) -> tuple[str | None, str | None]:
    return refusal.value.step_id, refusal.value.parameter


def test_a_value_of_the_wrong_type_names_its_step_and_its_parameter() -> None:
    workflow = _build_loaded_workflow()

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_step("raise", update_component, component_type=7, name="gas")

    assert _find_place(refusal) == ("raise", "component_type")


def test_a_missing_argument_names_its_step_and_its_parameter() -> None:
    workflow = _build_loaded_workflow()

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_step("raise", update_component, name="gas")

    assert _find_place(refusal) == ("raise", "component_type")


def test_an_unknown_argument_names_itself() -> None:
    workflow = _build_loaded_workflow()

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_step("check-gas", check_predicate, colour=1)

    assert _find_place(refusal) == ("check-gas", "colour")


def test_a_duplicate_step_id_names_its_step() -> None:
    workflow = _build_loaded_workflow()

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_step("load", load, Var("base"))

    assert _find_place(refusal) == ("load", None)


def test_a_malformed_step_id_names_its_step() -> None:
    workflow = _build_loaded_workflow()

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_step("Raise Gas", load, Var("base"))

    assert _find_place(refusal) == ("Raise Gas", None)


def test_a_reference_of_the_wrong_type_names_its_step_and_its_parameter() -> None:
    workflow = _build_loaded_workflow().add_variable("step_mw", float, default=20.0)

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_step("raise", update_component, component_type=Var("step_mw"), name="gas")

    assert _find_place(refusal) == ("raise", "component_type")


def test_an_expression_with_a_syntax_error_names_its_step_and_its_parameter() -> None:
    workflow = _build_loaded_workflow()

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_step("cost", calculate, expression="sum(")

    assert _find_place(refusal) == ("cost", "expression")


def test_a_refusal_that_no_step_raises_names_no_step() -> None:
    with pytest.raises(WorkflowError) as refusal:
        Workflow("raise-gas").add_variable("Step MW", float)

    assert _find_place(refusal) == (None, None)


def test_the_message_of_a_refusal_is_unchanged() -> None:
    workflow = _build_loaded_workflow()

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_step("raise", update_component, component_type=7, name="gas")

    assert str(refusal.value) == (
        "step 'raise', argument 'component_type', holds 7, which is not str"
    )


_NET_MAKING_STEPS = """\
from tz_ps_conductor import Network

from tz_ps_workflow import step


@step(name="odd.make_net", version=1)
def make_net(name: str) -> Network:
    raise NotImplementedError
"""


def test_a_step_whose_network_names_no_framework_names_its_step(
    install_step_package: Callable[..., None],
) -> None:
    install_step_package(
        "odd-steps", {"odd_steps.steps": _NET_MAKING_STEPS}, {"odd": "odd_steps.steps"}
    )
    # The package is written at run time, so the step is reached by name.
    make_net = importlib.import_module("odd_steps.steps").make_net

    with pytest.raises(WorkflowError) as refusal:
        Workflow("raise-gas").add_step("make", make_net, "a")

    assert _find_place(refusal) == ("make", None)


def test_a_pass_limit_of_the_wrong_type_names_the_loop_and_its_parameter() -> None:
    workflow = _build_loaded_workflow().add_variable("step_mw", float, default=20.0)
    body = (
        LoopBody()
        .add_step("solve", solve)
        .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
    )

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_loop_until("raise-loop", max_passes=Var("step_mw"), body=body)

    assert _find_place(refusal) == ("raise-loop", "max_passes")


def test_a_pass_limit_below_one_names_the_loop_and_its_parameter() -> None:
    workflow = _build_loaded_workflow()
    body = (
        LoopBody()
        .add_step("solve", solve)
        .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
    )

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_loop_until("raise-loop", max_passes=0, body=body)

    assert _find_place(refusal) == ("raise-loop", "max_passes")


def test_a_pass_limit_that_is_a_literal_of_the_wrong_type_names_its_parameter() -> None:
    # The wrong-type test above passes a Var, which the graph check places. A literal never
    # reaches that check, so it is placed by the builder or not at all.
    workflow = _build_loaded_workflow()
    body = (
        LoopBody()
        .add_step("solve", solve)
        .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
    )

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_loop_until(
            "raise-loop",
            max_passes="three",  # type: ignore[arg-type]
            body=body,
        )

    assert _find_place(refusal) == ("raise-loop", "max_passes")


def test_a_loop_with_no_stop_condition_names_the_loop() -> None:
    workflow = _build_loaded_workflow()

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_loop_until(
            "raise-loop", max_passes=3, body=LoopBody().add_step("solve", solve)
        )

    assert _find_place(refusal) == ("raise-loop", None)


def test_the_innermost_step_names_a_refusal_inside_a_loop() -> None:
    workflow = _build_loaded_workflow().add_variable("step_mw", float, default=20.0)
    body = (
        LoopBody()
        .add_step("raise", update_component, component_type=Var("step_mw"), name="gas")
        .add_step("solve", solve)
        .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
    )

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_loop_until("raise-loop", max_passes=3, body=body)

    assert _find_place(refusal) == ("raise", "component_type")


def test_a_for_each_over_items_that_are_no_tuple_names_its_items() -> None:
    workflow = _build_loaded_workflow().add_variable("step_mw", float, default=20.0)

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_for_each(
            "years", items=Var("step_mw"), body=LoopBody().add_step("solve", solve)
        )

    assert _find_place(refusal) == ("years", "items")


def test_a_for_each_that_starts_from_an_undeclared_variable_names_its_start() -> None:
    workflow = _build_loaded_workflow().add_variable("step_mw", float, default=20.0)

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_for_each(
            "years",
            items=Var("step_mw"),
            body=LoopBody().add_step("solve", solve),
            start=Var("nothing"),
        )

    assert _find_place(refusal) == ("years", "start")


def test_an_argument_given_twice_names_the_parameter_given_twice() -> None:
    workflow = _build_loaded_workflow()

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_step("again", load, Var("base"), version=Var("base"), colour=1)

    assert _find_place(refusal) == ("again", "version")


def test_an_entry_of_a_keyword_parameter_names_its_own_key() -> None:
    workflow = _build_loaded_workflow()

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_step(
            "raise", update_component, component_type="Generator", name="gas", p_nom=1
        )

    assert _find_place(refusal) == ("raise", "p_nom")


def test_a_reference_in_an_entry_of_a_keyword_parameter_names_its_own_key() -> None:
    workflow = _build_loaded_workflow().add_variable("step_mw", float, default=20.0)

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_step(
            "raise", update_component, component_type="Generator", name="gas", p_nom=Var("step_mw")
        )

    assert _find_place(refusal) == ("raise", "p_nom")


def test_a_keyword_that_is_not_a_python_name_names_itself() -> None:
    workflow = _build_loaded_workflow()

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_step(
            "raise", update_component, component_type="Generator", name="gas", **{"p nom": 1}
        )

    assert _find_place(refusal) == ("raise", "p nom")


def test_a_first_for_each_with_no_start_names_its_start() -> None:
    workflow = Workflow("raise-gas").add_network_variable("base", framework="pypsa")

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_for_each("years", items=Var("base"), body=LoopBody().add_step("solve", solve))

    assert _find_place(refusal) == ("years", "start")


def test_a_first_branch_step_with_no_input_names_that_step_and_its_input() -> None:
    workflow = Workflow("raise-gas").add_variable("is_on", bool)

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_condition(
            "if-on",
            Var("is_on"),
            then=Branch().add_step("solve", solve),
            otherwise=Branch().add_step("solve-off", solve),
        )

    assert _find_place(refusal) == ("solve", "net")


def test_a_first_branch_loop_with_no_start_names_that_loop_and_its_start() -> None:
    workflow = Workflow("raise-gas").add_variable("is_on", bool)
    body = (
        LoopBody()
        .add_step("solve", solve)
        .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
    )

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_condition(
            "if-on",
            Var("is_on"),
            then=Branch().add_loop_until("raise-loop", max_passes=3, body=body),
            otherwise=Branch().add_step("solve-off", solve),
        )

    assert _find_place(refusal) == ("raise-loop", "start")


def test_a_nested_load_whose_import_clashes_with_a_variable_names_that_load() -> None:
    # Arrange
    workflow = (
        Workflow("raise-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_on", bool)
        .add_variable("load", float, default=1.0)
    )

    # Act
    with pytest.raises(WorkflowError) as refusal:
        workflow.add_condition(
            "if-on",
            Var("is_on"),
            then=Branch().add_step("fetch", load, Var("base")),
            otherwise=Branch().add_step("fetch-off", load, Var("base")),
        )

    # Assert
    assert _find_place(refusal) == ("fetch", None)


def test_a_variable_that_clashes_with_a_step_s_output_names_no_step() -> None:
    workflow = _build_loaded_workflow()

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_variable("load_output", float, default=1.0)

    assert _find_place(refusal) == (None, None)
