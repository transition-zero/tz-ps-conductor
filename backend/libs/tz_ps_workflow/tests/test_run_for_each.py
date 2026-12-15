from __future__ import annotations

import importlib
import types
from collections.abc import Callable, Iterator

import pytest
from pydantic import JsonValue
from tz_ps_models import StepStatus, WorkflowRunStatus
from tz_ps_testing.workflow_runs import RUN_PROJECT, RUN_SECONDS, get_finished_run
from tz_ps_workflow import (
    Branch,
    FunctionBody,
    LoopBody,
    LoopInput,
    LoopItem,
    Output,
    Var,
    Workflow,
    WorkflowRun,
    for_each,
)
from tz_ps_workflow.errors import StepOutsideRunError
from tz_ps_workflow.graph import NodeState, NodeStatus, PassState

_LIST_STEPS = """\
import math
import threading
from enum import Enum

from tz_ps_workflow import Recovery, step
from tz_ps_workflow.steps import FeasibilityReport

started = threading.Event()
released = threading.Event()


class NegativeAmountError(Exception):
    pass


class Size(Enum):
    SMALL = 1
    LARGE = 10


class Supply(FeasibilityReport):
    supply: float


@step(name="lists.list_amounts", version=1, recovery=Recovery.RECOMPUTE)
def list_amounts(value: float, amounts: list[int]) -> tuple[int, ...]:
    return tuple(amounts)


@step(name="lists.list_sizes", version=1, recovery=Recovery.RECOMPUTE)
def list_sizes(value: float) -> tuple[Size, ...]:
    return (Size.LARGE, Size.SMALL)


@step(name="lists.list_endless_amounts", version=1, recovery=Recovery.RECOMPUTE)
def list_endless_amounts(value: float) -> tuple[float, ...]:
    return (5.0, math.inf)


@step(name="lists.add", version=1)
def add(value: float, amount: int) -> float:
    if amount < 0:
        raise NegativeAmountError(f"the amount {amount} is below 0")
    return value + amount


@step(name="lists.hold_at", version=1)
def hold_at(value: float, amount: int, held: int) -> float:
    if amount == held:
        started.set()
        released.wait(timeout=30.0)
    return value


@step(name="lists.try_supply", version=1, recovery=Recovery.RECOMPUTE)
def try_supply(supply: float) -> Supply:
    is_feasible = supply >= 5.0
    detail = None if is_feasible else f"the supply {supply} is below the load 5.0"
    return Supply(is_feasible=is_feasible, detail=detail, supply=supply)
"""


@pytest.fixture
def steps(install_step_package: Callable[..., None]) -> Iterator[types.ModuleType]:
    install_step_package(
        "list-steps", {"list_steps.steps": _LIST_STEPS}, {"lists": "list_steps.steps"}
    )
    steps = importlib.import_module("list_steps.steps")
    yield steps
    steps.released.set()


def _build_workflow(steps: types.ModuleType, amounts: list[int], body: LoopBody) -> Workflow:
    return (
        Workflow("lists")
        .add_variable("start", float)
        .add_step("amounts", steps.list_amounts, Var("start"), amounts=amounts)
        .add_for_each("count", start=Var("start"), items=Output("amounts"), body=body)
    )


def _build_adding_body(steps: types.ModuleType) -> LoopBody:
    return LoopBody().add_step("add", steps.add, LoopInput(), LoopItem())


def _list_rows(run: WorkflowRun) -> list[tuple[str, StepStatus, JsonValue]]:
    return [(record.step_key, record.status, record.item) for record in run.list_step_statuses()]


def test_each_pass_reads_its_item_and_the_output_of_the_pass_before_it(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _build_workflow(steps, [5, 3, 7], _build_adding_body(steps)).add_step(
        "after", steps.add, Output("count"), 0
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    outputs = [run.get_step_output(f"count/{number}/add") for number in (1, 2, 3)]
    assert outputs == [15.0, 18.0, 25.0]
    assert run.get_step_output("after") == 25.0


def test_each_pass_reads_a_variable_of_the_workflow(steps: types.ModuleType) -> None:
    # Arrange
    body = LoopBody().add_step("add", steps.add, LoopInput(), Var("increment"))
    workflow = (
        Workflow("lists")
        .add_variable("start", float)
        .add_variable("increment", int)
        .add_step("amounts", steps.list_amounts, Var("start"), amounts=[5, 3])
        .add_for_each("count", start=Var("start"), items=Output("amounts"), body=body)
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0, increment=2))

    # Assert
    assert [run.get_step_output(f"count/{number}/add") for number in (1, 2)] == [12.0, 14.0]


def test_each_pass_has_a_row_with_its_status_and_its_item(steps: types.ModuleType) -> None:
    # Arrange
    workflow = _build_workflow(steps, [5, 3], _build_adding_body(steps))

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0))

    # Assert
    assert _list_rows(run) == [
        ("amounts", StepStatus.SUCCEEDED, None),
        ("count", StepStatus.SUCCEEDED, None),
        ("count/1", StepStatus.SUCCEEDED, 5),
        ("count/1/add", StepStatus.SUCCEEDED, None),
        ("count/2", StepStatus.SUCCEEDED, 3),
        ("count/2/add", StepStatus.SUCCEEDED, None),
    ]
    assert all(record.finished_at is not None for record in run.list_step_statuses())


def test_the_row_of_a_pass_holds_its_item_as_json(steps: types.ModuleType) -> None:
    # Arrange
    body = LoopBody().add_step("add", steps.add, LoopInput(), 1)
    workflow = (
        Workflow("sizes")
        .add_variable("start", float)
        .add_step("sizes", steps.list_sizes, Var("start"))
        .add_for_each("count", start=Var("start"), items=Output("sizes"), body=body)
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0))

    # Assert
    items = {record.step_key: record.item for record in run.list_step_statuses()}
    assert (items["count/1"], items["count/2"]) == (10, 1)


def test_an_item_that_json_cannot_hold_fails_the_loop_before_its_first_pass(
    steps: types.ModuleType,
) -> None:
    # Arrange
    body = LoopBody().add_step("add", steps.add, LoopInput(), 1)
    workflow = (
        Workflow("endless")
        .add_variable("start", float)
        .add_step("amounts", steps.list_endless_amounts, Var("start"))
        .add_for_each("count", start=Var("start"), items=Output("amounts"), body=body)
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0))

    # Assert
    assert _list_rows(run) == [
        ("amounts", StepStatus.SUCCEEDED, None),
        ("count", StepStatus.FAILED, None),
    ]
    loop = run.list_step_statuses()[-1]
    assert (loop.error_type, loop.error_message) == (
        "UnsupportedValueError",
        "the item of the pass 'count/2' holds inf, and a plain value holds only finite floats",
    )


def test_an_empty_list_fails_the_loop_when_it_starts_with_a_typed_error(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _build_workflow(steps, [], _build_adding_body(steps))

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.FAILED
    assert _list_rows(run) == [
        ("amounts", StepStatus.SUCCEEDED, None),
        ("count", StepStatus.FAILED, None),
    ]
    loop = run.list_step_statuses()[-1]
    assert (loop.error_type, loop.error_message) == (
        "EmptyLoopItemsError",
        "the loop 'count' reads no item, and a loop over a list runs one pass for each item",
    )


def test_a_failed_pass_fails_its_loop_and_the_run_and_its_row_reads_failed(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _build_workflow(steps, [5, -3, 7], _build_adding_body(steps))

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.FAILED
    assert _list_rows(run) == [
        ("amounts", StepStatus.SUCCEEDED, None),
        ("count", StepStatus.FAILED, None),
        ("count/1", StepStatus.SUCCEEDED, 5),
        ("count/1/add", StepStatus.SUCCEEDED, None),
        ("count/2", StepStatus.FAILED, -3),
        ("count/2/add", StepStatus.FAILED, None),
    ]
    failed = {record.step_key: record for record in run.list_step_statuses()}["count/2"]
    assert (failed.error_type, failed.error_message) == (
        "NegativeAmountError",
        "the amount -3 is below 0",
    )


def test_a_cancel_during_pass_3_ends_pass_3_and_the_loop_as_cancelled(
    steps: types.ModuleType,
) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("hold", steps.hold_at, LoopInput(), LoopItem(), held=3)
        .add_step("add", steps.add, Output("hold"), LoopItem())
    )
    run = _build_workflow(steps, [1, 2, 3, 4], body).run(project=RUN_PROJECT, start=0.0)
    try:
        assert steps.started.wait(timeout=RUN_SECONDS)

        # Act
        run.cancel()
    finally:
        steps.released.set()
    get_finished_run(run)

    # Assert
    assert run.get_status().status is WorkflowRunStatus.CANCELLED
    rows = _list_rows(run)
    assert rows[1] == ("count", StepStatus.CANCELLED, None)
    assert [row for row in rows if row[0].startswith("count/3")] == [
        ("count/3", StepStatus.CANCELLED, 3),
        ("count/3/hold", StepStatus.SUCCEEDED, None),
    ]
    assert not [row for row in rows if row[0].startswith("count/4")]


def test_a_pass_with_an_infeasible_step_has_the_row_infeasible_and_its_pass_state_agrees(
    steps: types.ModuleType,
) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("solve", steps.try_supply, LoopInput())
        .add_step("raise", steps.add, LoopInput(), LoopItem())
    )
    workflow = _build_workflow(steps, [1, 2, 3], body)

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=2.0))

    # Assert
    rows = {record.step_key: record for record in run.list_step_statuses()}
    passes = [rows[f"count/{number}"] for number in (1, 2, 3)]
    assert [(row.status, row.detail) for row in passes] == [
        (StepStatus.INFEASIBLE, "the supply 2.0 is below the load 5.0"),
        (StepStatus.INFEASIBLE, "the supply 3.0 is below the load 5.0"),
        (StepStatus.SUCCEEDED, None),
    ]
    assert rows["count"].status is StepStatus.SUCCEEDED
    assert run.list_pass_statuses() == [
        PassState("count", (1,), NodeStatus.INFEASIBLE, "the supply 2.0 is below the load 5.0", 1),
        PassState("count", (2,), NodeStatus.INFEASIBLE, "the supply 3.0 is below the load 5.0", 2),
        PassState("count", (3,), NodeStatus.SUCCEEDED, item=3),
    ]


def test_a_pass_whose_call_holds_an_infeasible_step_has_the_call_and_the_row_infeasible(
    steps: types.ModuleType,
) -> None:
    # Arrange
    supply = (
        FunctionBody()
        .add_parameter("value", float)
        .add_step("solve", steps.try_supply, Var("value"))
        .add_step("raise", steps.add, Var("value"), 1)
        .set_result(Output("raise"))
    )
    workflow = (
        Workflow("lists")
        .add_variable("start", float)
        .add_function("supply", supply)
        .add_step("amounts", steps.list_amounts, Var("start"), amounts=[1, 2])
        .add_for_each(
            "count",
            start=Var("start"),
            items=Output("amounts"),
            body=LoopBody().add_call("supply-call", "supply", value=LoopInput()),
        )
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=4.0))

    # Assert
    rows = {record.step_key: record for record in run.list_step_statuses()}
    detail = "the supply 4.0 is below the load 5.0"
    assert (rows["count/1/supply-call"].status, rows["count/1/supply-call"].detail) == (
        StepStatus.INFEASIBLE,
        detail,
    )
    assert (rows["count/1"].status, rows["count/1"].detail) == (StepStatus.INFEASIBLE, detail)
    assert rows["count/2/supply-call"].status is StepStatus.SUCCEEDED
    assert run.list_pass_statuses() == [
        PassState("count", (1,), NodeStatus.INFEASIBLE, detail, 1),
        PassState("count", (2,), NodeStatus.SUCCEEDED, item=2),
    ]
    nodes = {state.step_key: state.status for state in run.list_node_statuses()}
    assert nodes["count/2/supply-call"] is NodeStatus.SUCCEEDED


def test_a_run_up_to_an_infeasible_call_shows_the_condition_that_ends_its_function_as_run(
    steps: types.ModuleType,
) -> None:
    # Arrange
    supply = (
        FunctionBody()
        .add_parameter("value", float)
        .add_step("solve", steps.try_supply, Var("value"))
        .add_condition(
            "check",
            Var("value") > 0.0,
            then=Branch(),
            otherwise=Branch().add_step("retry", steps.try_supply, Var("value")),
        )
        .set_result(Var("value"))
    )
    workflow = (
        Workflow("supplies")
        .add_variable("start", float)
        .add_function("supply", supply)
        .add_call("supply-call", "supply", value=Var("start"))
        .add_step("after", steps.add, Output("supply-call"), 1)
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=4.0, up_to="supply-call"))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.STOPPED
    nodes = {state.step_key: state.status for state in run.list_node_statuses()}
    assert nodes["supply-call"] is NodeStatus.INFEASIBLE
    assert nodes["supply-call/check"] is NodeStatus.SUCCEEDED
    assert nodes["supply-call/retry"] is NodeStatus.SKIPPED
    assert nodes["after"] is NodeStatus.NOT_STARTED


def test_a_loop_over_a_list_inside_another_keys_each_pass_with_the_pass_of_each_loop(
    steps: types.ModuleType,
) -> None:
    # Arrange
    inner = (
        LoopBody()
        .add_step("inner-amounts", steps.list_amounts, LoopInput(), amounts=[10, 20])
        .add_for_each(
            "inner",
            start=LoopInput(),
            items=Output("inner-amounts"),
            body=_build_adding_body(steps),
        )
    )
    workflow = _build_workflow(steps, [1, 2], inner)

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0))

    # Assert
    passes = [(key, item) for key, _, item in _list_rows(run) if key.count("/") % 2 == 1]
    assert passes == [
        ("count/1", 1),
        ("count/1/inner/1", 10),
        ("count/1/inner/2", 20),
        ("count/2", 2),
        ("count/2/inner/1", 10),
        ("count/2/inner/2", 20),
    ]
    assert run.get_step_output("count/2/inner/2/add") == 60.0


def test_each_pass_of_a_loop_over_a_list_answers_a_state_for_each_node_and_for_the_pass(
    steps: types.ModuleType,
) -> None:
    # Arrange
    body = _build_adding_body(steps).add_condition(
        "if-large",
        Output("add") > 100.0,
        then=Branch().add_step("cap", steps.add, amount=0),
        otherwise=Branch(),
    )
    run = get_finished_run(
        _build_workflow(steps, [5, 3], body).run(project=RUN_PROJECT, start=10.0)
    )

    # Act
    nodes = run.list_node_statuses()
    passes = run.list_pass_statuses()

    # Assert
    assert nodes[1:] == [
        NodeState("count", "count", (), NodeStatus.SUCCEEDED),
        *(
            NodeState(f"count/{number}/{step_id}", step_id, (number,), status)
            for number in (1, 2)
            for step_id, status in [
                ("add", NodeStatus.SUCCEEDED),
                ("if-large", NodeStatus.SUCCEEDED),
                ("cap", NodeStatus.SKIPPED),
            ]
        ),
    ]
    assert passes == [
        PassState("count", (1,), NodeStatus.SUCCEEDED, item=5),
        PassState("count", (2,), NodeStatus.SUCCEEDED, item=3),
    ]


def test_a_pass_that_runs_no_step_answers_the_status_of_its_row(
    steps: types.ModuleType,
) -> None:
    # Arrange
    body = LoopBody().add_condition(
        "if-large",
        LoopItem() > 2,
        then=Branch().add_step("add", steps.add, LoopInput(), LoopItem()),
        otherwise=Branch(),
    )
    run = get_finished_run(
        _build_workflow(steps, [5, 7, 1], body).run(project=RUN_PROJECT, start=10.0)
    )

    # Act
    nodes = run.list_node_statuses()
    passes = run.list_pass_statuses()

    # Assert
    assert [row for row in _list_rows(run) if row[0].startswith("count/3")] == [
        ("count/3", StepStatus.SUCCEEDED, 1),
    ]
    assert [node for node in nodes if node.passes == (3,)] == [
        NodeState("count/3/if-large", "if-large", (3,), NodeStatus.SUCCEEDED),
        NodeState("count/3/add", "add", (3,), NodeStatus.SKIPPED),
    ]
    assert passes == [
        PassState("count", (number,), NodeStatus.SUCCEEDED, item=item)
        for number, item in [(1, 5), (2, 7), (3, 1)]
    ]


def test_a_loop_over_a_list_that_failed_in_pass_2_answers_no_node_of_pass_3(
    steps: types.ModuleType,
) -> None:
    # Arrange
    run = get_finished_run(
        _build_workflow(steps, [5, -3, 7], _build_adding_body(steps)).run(
            project=RUN_PROJECT, start=10.0
        )
    )

    # Act
    nodes = run.list_node_statuses()
    passes = run.list_pass_statuses()

    # Assert
    assert [(node.step_key, node.status) for node in nodes] == [
        ("amounts", NodeStatus.SUCCEEDED),
        ("count", NodeStatus.FAILED),
        ("count/1/add", NodeStatus.SUCCEEDED),
        ("count/2/add", NodeStatus.FAILED),
    ]
    assert passes == [
        PassState("count", (1,), NodeStatus.SUCCEEDED, item=5),
        PassState("count", (2,), NodeStatus.FAILED, "the amount -3 is below 0", -3),
    ]


def test_a_loop_over_a_list_called_outside_a_run_is_refused() -> None:
    with pytest.raises(StepOutsideRunError, match="'count'"):
        for_each(lambda value, item: value, start=1.0, items=(1,), id="count")
