from __future__ import annotations

import re
import types
from collections.abc import Callable

import pytest
from tz_ps_testing.workflow_steps import list_component_names
from tz_ps_workflow import (
    Branch,
    DuplicateStepError,
    EmptyLoopBodyError,
    Equal,
    FrameworkMismatchError,
    LoopBody,
    LoopInput,
    LoopItem,
    LoopItemOutsideForEachError,
    MissingArgumentError,
    Output,
    ReservedNameError,
    StepNotFoundError,
    StopConditionInForEachError,
    TypeMismatchError,
    Var,
    Workflow,
)
from tz_ps_workflow.steps import Scale, load, solve, update_component

_ITEM_STEPS = """\
from tz_ps_conductor import Network
from tz_ps_models import NetworkRef
from tz_ps_workflow import Recovery, step


@step(name="items.list_names", version=1, recovery=Recovery.RECOMPUTE)
def list_names(net: Network) -> tuple[str, ...]:
    return ()


@step(name="items.list_refs", version=1, recovery=Recovery.RECOMPUTE)
def list_refs(net: Network) -> tuple[NetworkRef, ...]:
    return ()


@step(name="items.list_mixed", version=1, recovery=Recovery.RECOMPUTE)
def list_mixed(net: Network) -> tuple[int | str, ...]:
    return ()


@step(name="items.list_optional", version=1, recovery=Recovery.RECOMPUTE)
def list_optional(net: Network) -> tuple[int | None, ...]:
    return ()


@step(name="items.list_pair", version=1, recovery=Recovery.RECOMPUTE)
def list_pair(net: Network) -> tuple[int, str]:
    return (1, "a")


@step(name="items.list_rows", version=1, recovery=Recovery.RECOMPUTE)
def list_rows(net: Network) -> tuple[list[int], ...]:
    return ()


@step(name="items.count", version=1, recovery=Recovery.RECOMPUTE)
def count(net: Network) -> int:
    return 0
"""


@pytest.fixture
def item_steps(build_step_module: Callable[[str, str], types.ModuleType]) -> types.ModuleType:
    return build_step_module("item_steps", _ITEM_STEPS)


def _start_workflow(year_steps: types.ModuleType) -> Workflow:
    return (
        Workflow("ten-years")
        .add_network_variable("base", framework="pypsa")
        .add_variable("load_growth", float, default=1.05)
        .add_step("load", load, Var("base"))
        .add_step("years-of-base", year_steps.list_years, Output("load"))
    )


def _build_cut_year(year_steps: types.ModuleType) -> LoopBody:
    return LoopBody().add_step("cut-year", year_steps.slice_year, LoopInput(), year=LoopItem())


def _add_years(workflow: Workflow, body: LoopBody) -> Workflow:
    return workflow.add_for_each(
        "years", start=Output("load"), items=Output("years-of-base"), body=body
    )


def test_add_for_each_refuses_a_body_with_a_stop_condition(year_steps: types.ModuleType) -> None:
    body = _build_cut_year(year_steps).set_finished_when(
        Var("load_growth") > 2.0, value=Output("cut-year")
    )

    with pytest.raises(StopConditionInForEachError, match="'years'"):
        _add_years(_start_workflow(year_steps), body)


def test_add_for_each_refuses_a_body_with_no_step(year_steps: types.ModuleType) -> None:
    with pytest.raises(EmptyLoopBodyError, match="'years'"):
        _add_years(_start_workflow(year_steps), LoopBody())


def test_add_for_each_refuses_items_that_are_not_a_reference(year_steps: types.ModuleType) -> None:
    add_for_each: Callable[..., Workflow] = _start_workflow(year_steps).add_for_each

    with pytest.raises(TypeMismatchError, match=r"loop 'years' takes \(2025, 2026\) as its items"):
        add_for_each(
            "years", start=Output("load"), items=(2025, 2026), body=_build_cut_year(year_steps)
        )


def test_add_for_each_refuses_a_start_that_is_not_a_reference(year_steps: types.ModuleType) -> None:
    add_for_each: Callable[..., Workflow] = _start_workflow(year_steps).add_for_each

    with pytest.raises(TypeMismatchError, match="loop 'years' takes 'one-bus' as its start"):
        add_for_each(
            "years",
            start="one-bus",
            items=Output("years-of-base"),
            body=_build_cut_year(year_steps),
        )


@pytest.mark.parametrize(
    ("step_name", "given"),
    [
        ("list_mixed", "tuple[int | str, ...]"),
        ("list_optional", "tuple[int | None, ...]"),
        ("list_pair", "tuple[int, str]"),
        ("list_rows", "tuple[list[int], ...]"),
        ("count", "int"),
    ],
)
def test_add_for_each_refuses_items_that_are_not_a_tuple_of_one_type_that_is_not_a_collection(
    year_steps: types.ModuleType, item_steps: types.ModuleType, step_name: str, given: str
) -> None:
    workflow = _start_workflow(year_steps).add_step(
        "items", getattr(item_steps, step_name), Output("load")
    )

    with pytest.raises(TypeMismatchError, match=f"loop 'years' reads {re.escape(given)} as"):
        workflow.add_for_each(
            "years", start=Output("load"), items=Output("items"), body=_build_cut_year(year_steps)
        )


def test_add_for_each_refuses_items_that_a_step_gives_as_a_list(
    year_steps: types.ModuleType,
) -> None:
    workflow = _start_workflow(year_steps).add_step(
        "names", list_component_names, Output("load"), component_type="Generator"
    )

    with pytest.raises(TypeMismatchError, match=r"loop 'years' reads list\[str\]"):
        workflow.add_for_each(
            "years", start=Output("load"), items=Output("names"), body=_build_cut_year(year_steps)
        )


def test_loop_item_takes_the_type_of_one_item(
    year_steps: types.ModuleType, item_steps: types.ModuleType
) -> None:
    workflow = _start_workflow(year_steps).add_step("names", item_steps.list_names, Output("load"))

    with pytest.raises(TypeMismatchError, match="'cut-year', argument 'year', reads str"):
        workflow.add_for_each(
            "years", start=Output("load"), items=Output("names"), body=_build_cut_year(year_steps)
        )


def test_a_body_step_that_reads_a_network_from_the_item_keeps_the_framework_of_the_items(
    year_steps: types.ModuleType, item_steps: types.ModuleType
) -> None:
    workflow = _start_workflow(year_steps).add_step("refs", item_steps.list_refs, Output("load"))
    body = LoopBody().add_step("load-item", load, LoopItem())

    workflow.add_for_each("each-ref", start=Output("load"), items=Output("refs"), body=body)


def test_a_body_reads_the_item_in_a_condition(year_steps: types.ModuleType) -> None:
    raise_2032 = Branch().add_step(
        "raise-2032", update_component, LoopInput(), "Load", "demand", p_set=Scale(1.2)
    )
    body = (
        LoopBody()
        .add_condition("if-2032", Equal(LoopItem(), 2032), then=raise_2032, otherwise=Branch())
        .add_step("cut-year", year_steps.slice_year, Output("if-2032"), year=LoopItem())
    )

    _add_years(_start_workflow(year_steps), body)


def test_a_condition_on_the_item_refuses_a_value_of_another_type(
    year_steps: types.ModuleType,
) -> None:
    body = LoopBody().add_condition(
        "if-2032", Equal(LoopItem(), "2032"), then=Branch(), otherwise=Branch()
    )

    with pytest.raises(TypeMismatchError, match="the condition of 'if-2032'"):
        _add_years(_start_workflow(year_steps), body)


def _build_cut_year_until(year_steps: types.ModuleType) -> LoopBody:
    return _build_cut_year(year_steps).set_finished_when(
        Var("load_growth") > 2.0, value=Output("cut-year")
    )


def test_loop_item_in_the_workflow_function_is_refused(year_steps: types.ModuleType) -> None:
    workflow = _start_workflow(year_steps)

    with pytest.raises(LoopItemOutsideForEachError, match=r"'cut-year'.*LoopItem\(\)"):
        workflow.add_step("cut-year", year_steps.slice_year, Output("load"), year=LoopItem())


def test_loop_item_in_the_body_of_loop_until_is_refused(year_steps: types.ModuleType) -> None:
    workflow = _start_workflow(year_steps).add_step("reload", load, Var("base"))

    with pytest.raises(LoopItemOutsideForEachError, match=r"'cut-year'.*LoopItem\(\)"):
        workflow.add_loop_until("inner", body=_build_cut_year_until(year_steps), max_passes=3)


def test_loop_item_in_a_loop_until_inside_a_loop_over_a_list_is_refused(
    year_steps: types.ModuleType,
) -> None:
    body = LoopBody().add_loop_until("inner", body=_build_cut_year_until(year_steps), max_passes=3)

    with pytest.raises(LoopItemOutsideForEachError, match=r"'cut-year'.*LoopItem\(\)"):
        _add_years(_start_workflow(year_steps), body)


def test_a_loop_over_a_list_with_no_start_starts_from_the_output_of_the_step_before_it(
    year_steps: types.ModuleType,
) -> None:
    with pytest.raises(
        TypeMismatchError, match=r"'cut-year', argument 'net', reads tuple\[int, \.\.\.\]"
    ):
        _start_workflow(year_steps).add_for_each(
            "years", items=Output("years-of-base"), body=_build_cut_year(year_steps)
        )


def test_add_for_each_refuses_a_loop_with_no_start_and_no_step_before_it(
    year_steps: types.ModuleType,
) -> None:
    with pytest.raises(MissingArgumentError, match="'years'"):
        Workflow("ten-years").add_for_each(
            "years", items=Var("base"), body=_build_cut_year(year_steps)
        )


def test_the_last_step_of_the_body_gives_the_type_of_the_start(
    year_steps: types.ModuleType,
) -> None:
    body = _build_cut_year(year_steps).add_step("solve", solve)

    with pytest.raises(TypeMismatchError, match="last step of the loop 'years' gives SolveResult"):
        _add_years(_start_workflow(year_steps), body)


def test_the_last_step_of_the_body_gives_the_framework_of_the_start(
    year_steps: types.ModuleType,
) -> None:
    body = _build_cut_year(year_steps).add_step("other", load, Var("other"))
    workflow = (
        Workflow("ten-years")
        .add_network_variable("base", framework="pypsa")
        .add_network_variable("other", framework="calliope")
        .add_step("load", load, Var("base"))
        .add_step("years-of-base", year_steps.list_years)
    )

    with pytest.raises(FrameworkMismatchError, match="'years'.*calliope"):
        _add_years(workflow, body)


def test_a_body_reads_no_output_from_before_its_loop(year_steps: types.ModuleType) -> None:
    body = LoopBody().add_step("cut-year", year_steps.slice_year, Output("load"), year=LoopItem())

    with pytest.raises(StepNotFoundError, match="'cut-year'.*'load'"):
        _add_years(_start_workflow(year_steps), body)


def test_add_for_each_refuses_a_step_id_that_the_workflow_holds(
    year_steps: types.ModuleType,
) -> None:
    body = LoopBody().add_step("load", year_steps.slice_year, LoopInput(), year=LoopItem())

    with pytest.raises(DuplicateStepError, match="'load'"):
        _add_years(_start_workflow(year_steps), body)


@pytest.mark.parametrize("step_id", ["recorded", "output"])
def test_a_body_step_of_a_loop_over_a_list_may_not_take_a_name_a_pass_keeps_its_objects_under(
    year_steps: types.ModuleType, step_id: str
) -> None:
    # Arrange
    body = LoopBody().add_step(step_id, year_steps.slice_year, LoopInput(), year=LoopItem())
    workflow = _start_workflow(year_steps)

    # Act
    with pytest.raises(ReservedNameError) as refusal:
        _add_years(workflow, body)
    workflow.add_step(step_id, year_steps.slice_year, Output("load"), year=2030)

    # Assert
    assert refusal.value.step_id == step_id


@pytest.mark.parametrize("name", ["loop_item", "loop_input"])
def test_a_loop_over_a_list_reserves_the_names_of_its_pass_function(
    year_steps: types.ModuleType, name: str
) -> None:
    workflow = _start_workflow(year_steps).add_variable(name, float, default=1.0)

    with pytest.raises(ReservedNameError, match=repr(name)):
        _add_years(workflow, _build_cut_year(year_steps))


@pytest.mark.parametrize("name", ["start", "items", "id"])
def test_a_body_cannot_read_a_variable_with_the_name_of_a_keyword_of_for_each(
    year_steps: types.ModuleType, name: str
) -> None:
    workflow = _start_workflow(year_steps).add_variable(name, float, default=1.0)
    body = _build_cut_year(year_steps).add_step(
        "grow-load", update_component, Output("cut-year"), "Load", "demand", p_set=Scale(Var(name))
    )

    with pytest.raises(ReservedNameError, match=f"'years'.*{name!r}.*for_each"):
        _add_years(workflow, body)
