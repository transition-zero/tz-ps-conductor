from __future__ import annotations

import types
from collections.abc import Callable

import pytest
from tz_ps_models import NetworkRef
from tz_ps_testing.workflow_steps import (
    calculate_component_count,
    is_converged,
    list_component_names,
    set_fuel_cost,
    set_marginal_cost,
)
from tz_ps_workflow import (
    Branch,
    DuplicateStepError,
    EmptyLoopBodyError,
    LoopBody,
    LoopInput,
    LoopItem,
    LoopItemOutsideLoopError,
    MissingArgumentError,
    Output,
    ReservedNameError,
    StepNotFoundError,
    TypeMismatchError,
    UnexpectedStopConditionError,
    UnsupportedLoopItemsError,
    UnsupportedVariableTypeError,
    Var,
    Workflow,
)
from tz_ps_workflow.steps import load, save

_LONG_NAME = "A" + "b" * 83

_ITEM_STEPS = f"""\
from enum import StrEnum

from tz_ps_composer import Network
from tz_ps_workflow import Recovery, step


class {_LONG_NAME}(StrEnum):
    GAS = "gas"


@step(name="items.list_pairs", version=1, recovery=Recovery.RECOMPUTE)
def list_pairs(net: Network) -> tuple[int, str]:
    return (1, "gas")


@step(name="items.list_groups", version=1, recovery=Recovery.RECOMPUTE)
def list_groups(net: Network) -> list[list[str]]:
    return [["gas"]]


@step(name="items.list_labels", version=1, recovery=Recovery.RECOMPUTE)
def list_labels(net: Network) -> dict[str, str]:
    return {{"gas": "Gas"}}


@step(name="items.list_long_names", version=1, recovery=Recovery.RECOMPUTE)
def list_long_names(net: Network) -> tuple[{_LONG_NAME}, ...]:
    return ({_LONG_NAME}.GAS,)
"""


@pytest.fixture
def item_steps(
    build_step_module: Callable[[str, str], types.ModuleType],
) -> types.ModuleType:
    """Steps whose return types a loop over a list refuses as its items."""
    return build_step_module("item_steps", _ITEM_STEPS)


def _start_workflow() -> Workflow:
    return (
        Workflow("each-generator")
        .add_variable("base", NetworkRef)
        .add_variable("cost", float, default=5.0)
        .add_step("load", load, Var("base"))
        .add_step("names", list_component_names, Output("load"), "Generator")
    )


def _build_body() -> LoopBody:
    return LoopBody().add_step("cheaper", set_marginal_cost, LoopInput(), LoopItem(), Var("cost"))


def _add_loop(workflow: Workflow, body: LoopBody, items: object = Output("names")) -> Workflow:
    return workflow.add_for_each(
        "each-name",
        start=Output("load"),
        items=items,  # type: ignore[arg-type]
        body=body,
    )


def test_add_for_each_refuses_a_body_with_a_stop_condition() -> None:
    body = _build_body().set_finished_when(Var("cost") > 1.0, value=LoopInput())

    with pytest.raises(UnexpectedStopConditionError, match="'each-name'"):
        _add_loop(_start_workflow(), body)


def test_add_for_each_refuses_a_body_with_no_step() -> None:
    with pytest.raises(EmptyLoopBodyError, match="'each-name'"):
        _add_loop(_start_workflow(), LoopBody())


def test_add_for_each_refuses_items_that_name_no_step_output() -> None:
    with pytest.raises(UnsupportedLoopItemsError, match="'each-name'.*2025"):
        _add_loop(_start_workflow(), _build_body(), items=(2025, 2026))


def test_add_for_each_refuses_items_whose_step_gives_no_list_or_tuple() -> None:
    workflow = _start_workflow().add_step(
        "count", calculate_component_count, Output("load"), "Generator"
    )

    with pytest.raises(UnsupportedLoopItemsError, match="'each-name'.*int"):
        _add_loop(workflow, _build_body(), items=Output("count"))


def test_add_for_each_refuses_items_of_two_types(item_steps: types.ModuleType) -> None:
    workflow = _start_workflow().add_step("pairs", item_steps.list_pairs, Output("load"))

    with pytest.raises(UnsupportedLoopItemsError, match="'each-name'.*tuple"):
        _add_loop(workflow, _build_body(), items=Output("pairs"))


def test_add_for_each_refuses_items_that_are_collections(item_steps: types.ModuleType) -> None:
    workflow = _start_workflow().add_step("groups", item_steps.list_groups, Output("load"))

    with pytest.raises(UnsupportedLoopItemsError, match="'each-name'.*list"):
        _add_loop(workflow, _build_body(), items=Output("groups"))


def test_add_for_each_refuses_items_that_are_a_mapping(item_steps: types.ModuleType) -> None:
    workflow = _start_workflow().add_step("labels", item_steps.list_labels, Output("load"))

    with pytest.raises(UnsupportedLoopItemsError, match="'each-name'.*dict"):
        _add_loop(workflow, _build_body(), items=Output("labels"))


def test_add_for_each_refuses_an_item_type_longer_than_a_line_of_its_pass_function(
    item_steps: types.ModuleType,
) -> None:
    workflow = _start_workflow().add_step("long", item_steps.list_long_names, Output("load"))

    with pytest.raises(UnsupportedLoopItemsError, match="'each-name'.*84"):
        _add_loop(workflow, _build_body(), items=Output("long"))


@pytest.mark.parametrize("place", ["workflow", "branch", "loop_until"])
def test_loop_item_outside_the_body_of_a_loop_over_a_list_is_refused(place: str) -> None:
    workflow = _start_workflow().add_step("cheap", set_fuel_cost, Output("load"), "gas", 1.0)
    step = ("cheaper", set_marginal_cost, Output("load"), LoopItem(), 1.0)

    with pytest.raises(LoopItemOutsideLoopError, match="'cheaper'"):
        if place == "workflow":
            workflow.add_step(*step)
        elif place == "branch":
            branch = Branch().add_step(*step)
            workflow.add_condition("if-low", Var("cost") < 5.0, then=branch, otherwise=Branch())
        else:
            body = (
                LoopBody()
                .add_step("cheaper", set_marginal_cost, LoopInput(), LoopItem(), 1.0)
                .set_finished_when(Var("cost") > 1.0, value=Output("cheaper"))
            )
            workflow.add_loop_until("wait", body=body, max_passes=3)


def test_the_item_of_a_pass_takes_the_item_type_of_the_items() -> None:
    workflow = _start_workflow()
    body = LoopBody().add_step("cheaper", set_marginal_cost, LoopInput(), "gas", LoopItem())

    with pytest.raises(TypeMismatchError, match="'cheaper'.*'cost_per_mwh'.*float"):
        _add_loop(workflow, body)
    _add_loop(workflow, _build_body())


def test_a_loop_over_a_list_gives_the_type_that_it_passes_from_pass_to_pass() -> None:
    workflow = _add_loop(_start_workflow(), _build_body())

    with pytest.raises(TypeMismatchError, match="'is-converged'.*'result'.*Network"):
        workflow.copy().add_step("is-converged", is_converged, Output("each-name"))
    workflow.add_step("save", save, as_new_version_of=Var("base"))


def test_add_for_each_refuses_a_body_whose_last_step_gives_another_type() -> None:
    body = LoopBody().add_step("count", calculate_component_count, LoopInput(), "Generator")

    with pytest.raises(TypeMismatchError, match="'each-name'.*int.*Network"):
        _add_loop(_start_workflow(), body)


def test_a_body_of_a_loop_over_a_list_reads_no_output_from_before_its_loop() -> None:
    body = LoopBody().add_step("cheaper", set_fuel_cost, Output("load"), "gas", 1.0)

    with pytest.raises(StepNotFoundError, match="LoopItem"):
        _add_loop(_start_workflow(), body)


def test_a_step_id_of_a_body_is_unique_across_the_workflow() -> None:
    body = LoopBody().add_step("names", set_marginal_cost, LoopInput(), LoopItem(), 1.0)

    with pytest.raises(DuplicateStepError, match="'names'"):
        _add_loop(_start_workflow(), body)


def test_a_variable_that_a_body_reads_takes_no_keyword_of_for_each() -> None:
    workflow = (
        Workflow("each-generator")
        .add_variable("base", NetworkRef)
        .add_variable("items", float, default=5.0)
        .add_step("load", load, Var("base"))
        .add_step("names", list_component_names, Output("load"), "Generator")
    )
    body = LoopBody().add_step("cheaper", set_marginal_cost, LoopInput(), LoopItem(), Var("items"))

    with pytest.raises(ReservedNameError, match="'items'.*for_each"):
        _add_loop(workflow, body)


def test_a_variable_does_not_take_the_name_of_the_item_of_a_loop_body() -> None:
    workflow = _start_workflow().add_variable("loop_item", float, default=1.0)

    with pytest.raises(ReservedNameError, match="loop_item"):
        _add_loop(workflow, _build_body())


def test_add_for_each_refuses_a_loop_with_no_step_before_it_and_no_start() -> None:
    workflow = Workflow("each-generator").add_variable("base", NetworkRef)

    with pytest.raises(MissingArgumentError, match="'each-name'"):
        workflow.add_for_each("each-name", items=Output("names"), body=_build_body())


def test_a_variable_holds_no_list_of_items() -> None:
    with pytest.raises(UnsupportedVariableTypeError, match="'years'"):
        Workflow("each-year").add_variable("years", tuple[int, ...])
