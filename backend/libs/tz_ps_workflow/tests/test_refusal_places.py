from __future__ import annotations

import pytest
from tz_ps_workflow import Var, Workflow, WorkflowError
from tz_ps_workflow.steps import calculate, check_predicate, load, update_component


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


def test_a_missing_argument_names_its_step() -> None:
    workflow = _build_loaded_workflow()

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_step("raise", update_component, name="gas")

    assert _find_place(refusal) == ("raise", None)


def test_an_unknown_argument_names_its_step() -> None:
    workflow = _build_loaded_workflow()

    with pytest.raises(WorkflowError) as refusal:
        workflow.add_step("check-gas", check_predicate, nonsense=1)

    assert _find_place(refusal) == ("check-gas", None)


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
