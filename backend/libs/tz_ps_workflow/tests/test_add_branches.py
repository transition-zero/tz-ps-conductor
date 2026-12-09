from __future__ import annotations

import types
from collections.abc import Callable

import pytest
import tz_ps_testing.workflow_steps
from tz_ps_workflow import (
    BranchBody,
    BranchStart,
    BranchStartOutsideBranchesError,
    BranchValue,
    BranchValueOutsideBranchesError,
    DuplicateStepError,
    EmptyBranchBodyError,
    InvalidBranchValuesError,
    InvalidParallelLimitError,
    LoopBody,
    LoopInput,
    MalformedNameError,
    MissingArgumentError,
    Output,
    ReservedNameError,
    SaveInBranchError,
    StepNotFoundError,
    StopConditionInForEachError,
    TypeMismatchError,
    UnknownBranchValueError,
    Var,
    Workflow,
)
from tz_ps_workflow.graph import BranchesStep
from tz_ps_workflow.steps import Set, load, save, solve, update_component

_PRICES = (80.0, 120.0, 160.0, 200.0)


def _start_workflow() -> Workflow:
    return (
        Workflow("grid-price-sweep")
        .add_network_variable("base", framework="pypsa")
        .add_variable("max_parallel", int, default=4)
        .add_step("load", load, Var("base"))
    )


def _build_set_price() -> BranchBody:
    return BranchBody().add_step(
        "set-price",
        update_component,
        BranchStart(),
        "Generator",
        "grid",
        marginal_cost=Set(BranchValue("price")),
    )


def _add_sweep(workflow: Workflow, body: BranchBody, **over: tuple[object, ...]) -> Workflow:
    return workflow.add_branches(
        "sweep",
        over=over or {"price": _PRICES},
        max_parallel=Var("max_parallel"),
        body=body,
    )


def test_add_branches_holds_its_values_its_limit_and_its_body() -> None:
    # Act
    workflow = _add_sweep(_start_workflow(), _build_set_price().add_step("solve", solve))

    # Assert
    (_, step) = workflow._graph.steps
    assert isinstance(step, BranchesStep)
    assert (step.step_id, step.start, step.max_parallel) == (
        "sweep",
        Output("load"),
        Var("max_parallel"),
    )
    assert step.over == {"price": _PRICES}
    assert step.branch_count == 4
    assert [held.step_id for held in step.steps] == ["set-price", "solve"]


def test_a_branch_body_with_no_step_is_refused() -> None:
    with pytest.raises(EmptyBranchBodyError, match="'sweep'"):
        _add_sweep(_start_workflow(), BranchBody())


def test_a_branch_body_with_a_stop_condition_is_refused() -> None:
    body = _build_set_price()
    # A BranchBody has no set_finished_when, so a LoopBody's items stand in for a hand edit.
    loop_body = LoopBody().set_finished_when(Var("max_parallel") > 2, value=LoopInput())
    body._steps = loop_body._items  # type: ignore[assignment]

    with pytest.raises(StopConditionInForEachError, match="'sweep'"):
        _add_sweep(_start_workflow(), body)


def test_a_duplicate_step_id_in_a_branch_body_is_refused() -> None:
    body = _build_set_price()

    with pytest.raises(DuplicateStepError, match="'set-price'"):
        body.add_step("set-price", solve)


def test_a_step_id_that_a_step_before_the_branches_holds_is_refused() -> None:
    body = BranchBody().add_step("load", update_component, BranchStart(), "Generator", "grid")

    with pytest.raises(DuplicateStepError, match="'load'"):
        _add_sweep(_start_workflow(), body)


def test_branch_values_of_different_lengths_are_refused() -> None:
    body = _build_set_price()

    with pytest.raises(InvalidBranchValuesError, match="different lengths"):
        _add_sweep(_start_workflow(), body, price=_PRICES, cap=(1.0, 2.0))


def test_a_branch_value_with_no_value_is_refused() -> None:
    with pytest.raises(InvalidBranchValuesError, match="holds no value"):
        _add_sweep(_start_workflow(), _build_set_price(), price=())


def test_a_branches_step_that_names_no_branch_value_is_refused() -> None:
    workflow = _start_workflow()

    with pytest.raises(InvalidBranchValuesError, match="names no branch value"):
        workflow.add_branches("sweep", over={}, body=_build_set_price())


def test_a_branch_value_that_is_not_a_tuple_is_refused() -> None:
    add_branches: Callable[..., Workflow] = _start_workflow().add_branches

    with pytest.raises(InvalidBranchValuesError, match="holds a tuple"):
        add_branches("sweep", over={"price": [80.0, 120.0]}, body=_build_set_price())


@pytest.mark.parametrize("held", [[1.0, 2.0], {"a": 1.0}])
def test_a_branch_value_that_is_not_a_scalar_is_refused(held: object) -> None:
    """A branch value becomes a column of the report and a field of the branch outcome, and
    both hold a scalar, so a list reaches the outcome and cannot be built."""
    from tz_ps_testing.workflow_steps import set_description

    body = BranchBody().add_step(
        "describe", set_description, BranchStart(), description=BranchValue("selection")
    )

    with pytest.raises(InvalidBranchValuesError, match="one bool, int, float, str or None"):
        _add_sweep(_start_workflow(), body, selection=(held,))


def test_a_branch_value_that_is_an_enum_member_is_accepted() -> None:
    """The check reads the serialized form, so a member passes on the scalar it writes as."""
    from tz_ps_testing.workflow_steps import Fuel, set_carrier

    body = BranchBody().add_step(
        "carrier", set_carrier, BranchStart(), generators=["gas"], carrier=BranchValue("fuel")
    )

    workflow = _add_sweep(_start_workflow(), body, fuel=(Fuel.GAS,))

    assert isinstance(workflow, Workflow)


def test_a_branch_value_name_that_is_not_a_python_name_is_refused() -> None:
    with pytest.raises(MalformedNameError, match="variable name 'Price'"):
        _add_sweep(_start_workflow(), _build_set_price(), Price=_PRICES)


def test_a_branch_value_of_more_than_one_type_is_refused() -> None:
    with pytest.raises(TypeMismatchError, match="more than one type"):
        _add_sweep(_start_workflow(), _build_set_price(), price=(80.0, "high"))


def test_a_parallel_limit_below_one_is_refused() -> None:
    workflow = _start_workflow()

    with pytest.raises(InvalidParallelLimitError, match="holds 0"):
        workflow.add_branches(
            "sweep", over={"price": _PRICES}, max_parallel=0, body=_build_set_price()
        )


def test_a_parallel_limit_that_reads_a_variable_of_another_type_is_refused() -> None:
    workflow = _start_workflow().add_variable("tolerance", float, default=0.01)

    with pytest.raises(TypeMismatchError, match="max_parallel of the branches step 'sweep' reads"):
        workflow.add_branches(
            "sweep",
            over={"price": _PRICES},
            max_parallel=Var("tolerance"),
            body=_build_set_price(),
        )


def test_a_save_in_a_branch_body_is_refused() -> None:
    body = _build_set_price().add_step("keep", save, as_new_version_of=Var("base"))

    with pytest.raises(SaveInBranchError, match="'keep'"):
        _add_sweep(_start_workflow(), body)


def test_a_save_of_another_package_in_a_branch_body_is_allowed(
    year_steps: types.ModuleType,
) -> None:
    """The refusal names the built-in save; no check can tell a step of another package that
    writes a version from any other step."""
    body = _build_set_price().add_step("keep", tz_ps_testing.workflow_steps.save, title="a branch")

    workflow = _add_sweep(_start_workflow(), body)

    assert [step.step_id for step in workflow._graph.steps] == ["load", "sweep"]


def test_a_branches_step_with_no_step_before_it_and_no_start_is_refused() -> None:
    workflow = Workflow("sweep-first").add_network_variable("base", framework="pypsa")

    with pytest.raises(MissingArgumentError, match="no step before it and no start"):
        workflow.add_branches("sweep", over={"price": _PRICES}, body=_build_set_price())


def test_a_branch_value_that_the_branches_step_does_not_name_is_refused() -> None:
    body = BranchBody().add_step(
        "set-price",
        update_component,
        BranchStart(),
        "Generator",
        "grid",
        marginal_cost=Set(BranchValue("cap")),
    )

    with pytest.raises(UnknownBranchValueError, match="BranchValue\\('cap'\\)"):
        _add_sweep(_start_workflow(), body)


def test_branch_start_outside_a_branch_body_is_refused() -> None:
    workflow = _start_workflow()

    with pytest.raises(BranchStartOutsideBranchesError, match="BranchStart\\(\\)"):
        workflow.add_step("solve", solve, BranchStart())


def test_a_branch_value_outside_a_branch_body_is_refused() -> None:
    workflow = _start_workflow()

    with pytest.raises(BranchValueOutsideBranchesError, match="BranchValue\\('price'\\)"):
        workflow.add_step(
            "set-price",
            update_component,
            Output("load"),
            "Generator",
            "grid",
            marginal_cost=Set(BranchValue("price")),
        )


def test_a_branch_body_reads_no_step_before_its_branches_step() -> None:
    body = BranchBody().add_step("set-price", update_component, Output("load"), "Generator", "grid")

    with pytest.raises(StepNotFoundError, match="a branch body reads only its own steps"):
        _add_sweep(_start_workflow(), body)


def test_a_variable_named_after_a_keyword_of_run_branches_is_refused() -> None:
    body = BranchBody().add_step(
        "set-price",
        update_component,
        BranchStart(),
        "Generator",
        "grid",
        marginal_cost=Set(Var("over")),
    )
    workflow = _start_workflow().add_variable("over", float, default=1.0)

    with pytest.raises(ReservedNameError, match="goes to run_branches"):
        _add_sweep(workflow, body)
