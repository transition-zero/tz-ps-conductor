from __future__ import annotations

import importlib
import re
import types
from collections.abc import Callable

import pytest
from pydantic import JsonValue
from tz_ps_models import ObjectKey, StepStatus, WorkflowRunStatus
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_workflow import (
    Branch,
    LoopBody,
    LoopInput,
    LoopItem,
    Output,
    StepKeyNotFoundError,
    TypeMismatchError,
    Var,
    Workflow,
    WorkflowRun,
)
from tz_ps_workflow.graph import NodeState, NodeStatus, PassState

from tz_ps_conductor.dependencies import get_object_store, get_workflow_run_store

_STOP_STEPS = """\
from tz_ps_workflow import Recovery, step
from tz_ps_workflow.steps import FeasibilityReport


class Supply(FeasibilityReport):
    supply: float


@step(name="stops.list_amounts", version=1, recovery=Recovery.RECOMPUTE)
def list_amounts(value: float, amounts: list[int]) -> tuple[int, ...]:
    return tuple(amounts)


@step(name="stops.add", version=1)
def add(value: float, amount: int) -> float:
    return value + amount


@step(name="stops.add_again", version=1, recovery=Recovery.RECOMPUTE)
def add_again(value: float, amount: int) -> float:
    return value + amount


@step(name="stops.try_supply", version=1, recovery=Recovery.RECOMPUTE)
def try_supply(supply: float) -> Supply:
    return Supply(is_feasible=False, detail=f"the supply {supply} is short", supply=supply)
"""

_TEN_AMOUNTS = list(range(1, 11))


@pytest.fixture
def steps(install_step_package: Callable[..., None]) -> types.ModuleType:
    install_step_package(
        "stop-steps", {"stop_steps.steps": _STOP_STEPS}, {"stops": "stop_steps.steps"}
    )
    return importlib.import_module("stop_steps.steps")


def _build_workflow(steps: types.ModuleType, amounts: list[int], body: LoopBody) -> Workflow:
    return (
        Workflow("stops")
        .add_variable("start", float)
        .add_step("amounts", steps.list_amounts, Var("start"), amounts=amounts)
        .add_for_each("count", start=Var("start"), items=Output("amounts"), body=body)
        .add_step("after", steps.add, Output("count"), 0)
    )


def _build_adding_body(steps: types.ModuleType) -> LoopBody:
    return LoopBody().add_step("add", steps.add, LoopInput(), LoopItem())


def _build_two_step_body(steps: types.ModuleType) -> LoopBody:
    return _build_adding_body(steps).add_step("again", steps.add_again, Output("add"), 1)


def _build_counting_loop(steps: types.ModuleType, max_passes: int) -> Workflow:
    body = (
        LoopBody()
        .add_step("add", steps.add, LoopInput(), 1)
        .set_finished_when(Output("add") > Var("goal"), value=Output("add"))
    )
    return (
        Workflow("counting")
        .add_variable("start", float)
        .add_variable("goal", float)
        .add_step("first", steps.add, Var("start"), 0)
        .add_loop_until("count", body=body, max_passes=max_passes)
    )


def _list_rows(run: WorkflowRun) -> list[tuple[str, StepStatus, JsonValue]]:
    return [(record.step_key, record.status, record.item) for record in run.list_step_statuses()]


def _list_keys(run: WorkflowRun) -> list[str]:
    return [record.step_key for record in run.list_step_statuses()]


def _list_stored_modules() -> list[str]:
    return list(get_object_store().iterate_keys_under(ObjectKey("workflow-code")))


def test_a_run_up_to_pass_7_ends_stopped_after_pass_7_with_the_loop_row_stopped(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _build_workflow(steps, _TEN_AMOUNTS, _build_adding_body(steps))

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0, up_to="count/7"))

    # Assert
    assert str(run.get_status()) == "stopped, after 'count/7'"
    passes = [
        row
        for number in range(1, 8)
        for row in [
            (f"count/{number}", StepStatus.SUCCEEDED, number),
            (f"count/{number}/add", StepStatus.SUCCEEDED, None),
        ]
    ]
    assert _list_rows(run) == [
        ("amounts", StepStatus.SUCCEEDED, None),
        ("count", StepStatus.STOPPED, None),
        *passes,
    ]


@pytest.mark.parametrize(
    "stop", [pytest.param("first", id="record"), pytest.param("amounts", id="recompute")]
)
def test_a_run_up_to_a_top_level_step_ends_stopped_after_that_step(
    steps: types.ModuleType, stop: str
) -> None:
    # Arrange
    workflow = (
        Workflow("stops")
        .add_variable("start", float)
        .add_step("first", steps.add, Var("start"), 1)
        .add_step("amounts", steps.list_amounts, Output("first"), amounts=[1])
        .add_step("last", steps.add, Output("first"), 2)
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0, up_to=stop))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.STOPPED
    keys = ["first", "amounts"]
    assert _list_rows(run) == [
        (key, StepStatus.SUCCEEDED, None) for key in keys[: keys.index(stop) + 1]
    ]


def test_a_run_up_to_a_step_in_a_pass_ends_that_pass_and_its_loop_stopped(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _build_workflow(steps, [5, 3, 7], _build_two_step_body(steps))

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0, up_to="count/2/add"))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.STOPPED
    assert _list_rows(run) == [
        ("amounts", StepStatus.SUCCEEDED, None),
        ("count", StepStatus.STOPPED, None),
        ("count/1", StepStatus.SUCCEEDED, 5),
        ("count/1/add", StepStatus.SUCCEEDED, None),
        ("count/1/again", StepStatus.SUCCEEDED, None),
        ("count/2", StepStatus.STOPPED, 3),
        ("count/2/add", StepStatus.SUCCEEDED, None),
    ]
    assert run.get_step_output("count/2/add") == 9.0


def test_a_pass_that_the_stop_cuts_after_an_infeasible_step_reads_stopped(
    steps: types.ModuleType,
) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("solve", steps.try_supply, LoopInput())
        .add_step("raise", steps.add, LoopInput(), LoopItem())
    )
    workflow = _build_workflow(steps, [5, 3], body)

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0, up_to="count/1/solve"))

    # Assert
    rows = {record.step_key: record.status for record in run.list_step_statuses()}
    assert (rows["count/1/solve"], rows["count/1"]) == (StepStatus.INFEASIBLE, StepStatus.STOPPED)


def test_a_run_up_to_a_loop_ends_stopped_after_its_last_pass(steps: types.ModuleType) -> None:
    # Arrange
    workflow = _build_workflow(steps, [5, 3], _build_adding_body(steps))

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0, up_to="count"))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.STOPPED
    assert _list_rows(run) == [
        ("amounts", StepStatus.SUCCEEDED, None),
        ("count", StepStatus.SUCCEEDED, None),
        ("count/1", StepStatus.SUCCEEDED, 5),
        ("count/1/add", StepStatus.SUCCEEDED, None),
        ("count/2", StepStatus.SUCCEEDED, 3),
        ("count/2/add", StepStatus.SUCCEEDED, None),
    ]


def test_a_run_up_to_a_pass_of_a_loop_inside_a_loop_ends_each_pass_and_loop_around_it_stopped(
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
    workflow = _build_workflow(steps, [1, 2, 3], inner)

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0, up_to="count/2/inner/1"))

    # Assert
    rows = {key: status for key, status, _ in _list_rows(run)}
    assert {key: rows[key] for key in rows if key.startswith("count/2")} == {
        "count/2": StepStatus.STOPPED,
        "count/2/inner-amounts": StepStatus.SUCCEEDED,
        "count/2/inner": StepStatus.STOPPED,
        "count/2/inner/1": StepStatus.SUCCEEDED,
        "count/2/inner/1/add": StepStatus.SUCCEEDED,
    }
    assert (rows["count"], rows["count/1"], rows["count/1/inner"]) == (
        StepStatus.STOPPED,
        StepStatus.SUCCEEDED,
        StepStatus.SUCCEEDED,
    )
    assert not [key for key in rows if key.startswith("count/3")]


def test_a_run_up_to_a_pass_of_a_loop_until_ends_stopped_after_that_pass(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _build_counting_loop(steps, max_passes=5)

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0, goal=9.0, up_to="count/2"))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.STOPPED
    assert _list_rows(run) == [
        ("first", StepStatus.SUCCEEDED, None),
        ("count", StepStatus.STOPPED, None),
        ("count/1", StepStatus.SUCCEEDED, None),
        ("count/1/add", StepStatus.SUCCEEDED, None),
        ("count/2", StepStatus.SUCCEEDED, None),
        ("count/2/add", StepStatus.SUCCEEDED, None),
    ]


def test_a_run_up_to_a_loop_that_reaches_its_limit_ends_not_converged(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _build_counting_loop(steps, max_passes=2)

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0, goal=9.0, up_to="count"))

    # Assert
    assert str(run.get_status()) == "not_converged"
    assert _list_rows(run)[1] == ("count", StepStatus.NOT_CONVERGED, None)


def _build_branching_workflow(steps: types.ModuleType) -> Workflow:
    return (
        Workflow("stops")
        .add_variable("start", float)
        .add_step("first", steps.add, Var("start"), 0)
        .add_condition(
            "if-positive",
            Var("start") > 0.0,
            then=Branch().add_step("raise", steps.add, Output("first"), 1),
            otherwise=Branch(),
        )
        .add_step("last", steps.add, Output("first"), 2)
    )


def test_a_run_up_to_a_step_in_a_branch_that_the_run_takes_ends_stopped_after_it(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _build_branching_workflow(steps)

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0, up_to="raise"))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.STOPPED
    assert _list_keys(run) == ["first", "raise"]


def test_a_run_that_never_reaches_its_stop_runs_to_its_end(steps: types.ModuleType) -> None:
    # Arrange
    workflow = _build_branching_workflow(steps)

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=-1.0, up_to="raise"))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert _list_keys(run) == ["first", "last"]


@pytest.mark.parametrize("stop", ["count/4", "count/4/add"])
def test_a_pass_number_beyond_the_list_fails_the_loop_when_it_starts(
    steps: types.ModuleType, stop: str
) -> None:
    # Arrange
    workflow = _build_workflow(steps, [5, 3, 7], _build_adding_body(steps))

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0, up_to=stop))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.FAILED
    assert _list_keys(run) == ["amounts", "count"]
    loop = run.list_step_statuses()[-1]
    assert (loop.status, loop.error_type, loop.error_message) == (
        StepStatus.FAILED,
        "StepKeyNotFoundError",
        f"the run stops after {stop!r}, and the loop 'count' ends after pass 3",
    )


def test_a_pass_number_beyond_the_pass_limit_fails_the_loop_when_it_starts(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _build_counting_loop(steps, max_passes=3)

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0, goal=9.0, up_to="count/4"))

    # Assert
    assert _list_keys(run) == ["first", "count"]
    loop = run.list_step_statuses()[-1]
    assert (loop.status, loop.error_type, loop.error_message) == (
        StepStatus.FAILED,
        "StepKeyNotFoundError",
        "the run stops after 'count/4', and the loop 'count' ends after pass 3",
    )


@pytest.mark.parametrize(
    "stop",
    [
        pytest.param("nope", id="an id that no step has"),
        pytest.param("add", id="a step of a pass with no pass"),
        pytest.param("count/1/nope", id="an id that no step of the pass has"),
        pytest.param("amounts/1", id="a pass of a step that is not a loop"),
        pytest.param("count/add", id="a loop with no pass number"),
        pytest.param("count/one", id="a pass number that is not a number"),
        pytest.param("count/0", id="pass 0"),
        pytest.param("count/07", id="a pass number with a leading zero"),
        pytest.param("count/+1", id="a pass number with a sign"),
        pytest.param("count/1/add/1", id="a pass of a step in a pass"),
        pytest.param("count/", id="a trailing slash"),
        pytest.param("count//add", id="an empty part"),
        pytest.param("", id="empty"),
        pytest.param("if-big", id="a condition"),
    ],
)
def test_a_key_that_is_not_in_the_workflow_is_refused_before_anything_runs(
    steps: types.ModuleType, stop: str
) -> None:
    # Arrange
    workflow = _build_workflow(steps, [5, 3], _build_adding_body(steps)).add_condition(
        "if-big",
        Output("after") > 100.0,
        then=Branch().add_step("cap", steps.add, Output("after"), 0),
        otherwise=Branch(),
    )

    # Act
    expected = f"the workflow 'stops' has no step, loop or pass with the key {stop!r}"
    with pytest.raises(StepKeyNotFoundError, match=re.escape(expected)):
        workflow.run(project=RUN_PROJECT, start=0.0, up_to=stop)

    # Assert
    assert _list_stored_modules() == []
    assert get_workflow_run_store().list_unowned_runs(0.0) == []


def test_a_stop_that_is_not_text_is_refused_before_anything_runs(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _build_workflow(steps, [5, 3], _build_adding_body(steps))

    # Act
    with pytest.raises(TypeMismatchError, match="stops after 7"):
        workflow.run(project=RUN_PROJECT, start=0.0, up_to=7)  # type: ignore[arg-type]

    # Assert
    assert _list_stored_modules() == []


def test_the_run_record_keeps_the_step_key_that_the_run_stops_after(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _build_workflow(steps, [5, 3], _build_adding_body(steps))

    # Act
    stopped = workflow.run(project=RUN_PROJECT, start=0.0, up_to="count/1/add")
    whole = workflow.run(project=RUN_PROJECT, start=0.0)

    # Assert
    store = get_workflow_run_store()
    keys = [store.get(run.run_id).request.up_to_step_key for run in (stopped, whole)]
    assert keys == ["count/1/add", None]
    get_finished_run(stopped)
    get_finished_run(whole)


def test_a_stopped_run_answers_a_state_for_each_node_and_each_pass(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _build_workflow(steps, [5, 3, 7], _build_two_step_body(steps))
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0, up_to="count/2/add"))

    # Act
    nodes = run.list_node_statuses()
    passes = run.list_pass_statuses()

    # Assert
    assert nodes == [
        NodeState("amounts", "amounts", (), NodeStatus.SUCCEEDED),
        NodeState("count", "count", (), NodeStatus.STOPPED),
        NodeState("count/1/add", "add", (1,), NodeStatus.SUCCEEDED),
        NodeState("count/1/again", "again", (1,), NodeStatus.SUCCEEDED),
        NodeState("count/2/add", "add", (2,), NodeStatus.SUCCEEDED),
        NodeState("count/2/again", "again", (2,), NodeStatus.NOT_STARTED),
        NodeState("after", "after", (), NodeStatus.NOT_STARTED),
    ]
    assert passes == [
        PassState("count", (1,), NodeStatus.SUCCEEDED, item=5),
        PassState("count", (2,), NodeStatus.STOPPED, item=3),
    ]
