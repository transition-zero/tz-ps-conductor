from __future__ import annotations

import importlib
import types
from collections.abc import Callable, Iterable
from datetime import UTC, datetime
from typing import Final

import pytest
from pydantic import JsonValue
from tz_ps_models import ObjectKey, StepRecord, StepStatus, WorkflowRunStatus
from tz_ps_testing.workflow_runs import RUN_PROJECT, RUN_SECONDS, get_finished_run
from tz_ps_workflow import (
    Branch,
    LoopBody,
    LoopInput,
    OnLimit,
    Output,
    StoredModuleNotFoundError,
    Var,
    Workflow,
    WorkflowRun,
    get_workflow_run,
)
from tz_ps_workflow.graph import (
    ConditionStep,
    FinishCheck,
    ForEachStep,
    LoopStep,
    NodeState,
    NodeStatus,
    PassState,
    Step,
    StepCall,
    WorkflowGraph,
    list_node_statuses,
    list_pass_statuses,
)
from tz_ps_workflow.steps import update_component

from tz_ps_conductor.dependencies import get_object_store, get_workflow_run_store

_NODE_STEPS = """\
import threading

from tz_ps_workflow import Recovery, step
from tz_ps_workflow.steps import FeasibilityReport

started = threading.Event()
released = threading.Event()


class CheckFailedError(Exception):
    pass


class Supply(FeasibilityReport):
    supply: float


@step(name="nodes.add_one", version=1, recovery=Recovery.RECOMPUTE)
def add_one(value: float) -> float:
    return value + 1.0


@step(name="nodes.check_positive", version=1)
def check_positive(value: float) -> float:
    if value <= 0.0:
        raise CheckFailedError(f"the value {value} is not positive")
    return value


@step(name="nodes.wait_for_release", version=1)
def wait_for_release(value: float) -> float:
    started.set()
    released.wait(timeout=30.0)
    return value


@step(name="nodes.try_supply", version=1, recovery=Recovery.RECOMPUTE)
def try_supply(supply: float) -> Supply:
    is_feasible = supply >= 5.0
    detail = None if is_feasible else f"the supply {supply} is below the load 5.0"
    return Supply(is_feasible=is_feasible, detail=detail, supply=supply)
"""

_STARTED_AT: Final = datetime(2026, 11, 20, 9, 0, tzinfo=UTC)


@pytest.fixture
def steps(install_step_package: Callable[..., None]) -> types.ModuleType:
    install_step_package(
        "node-steps", {"node_steps.steps": _NODE_STEPS}, {"nodes": "node_steps.steps"}
    )
    return importlib.import_module("node_steps.steps")


def _start_workflow(name: str) -> Workflow:
    return Workflow(name).add_variable("start", float).add_variable("goal", float, default=2.5)


def _build_counting_body(steps: types.ModuleType) -> LoopBody:
    return (
        LoopBody()
        .add_step("add", steps.add_one, LoopInput())
        .set_finished_when(Output("add") > Var("goal"), value=Output("add"))
    )


def _add_halving_condition(body: LoopBody, steps: types.ModuleType) -> LoopBody:
    return body.add_condition(
        "if-large",
        Output("add") > 100.0,
        then=Branch().add_step("halve", steps.add_one),
        otherwise=Branch(),
    )


def _build_supply_body(steps: types.ModuleType) -> LoopBody:
    return (
        LoopBody()
        .add_step("solve", steps.try_supply, LoopInput())
        .set_finished_when(Output("solve").is_feasible, value=Output("solve").supply)
        .add_step("raise", steps.add_one, Output("solve").supply)
    )


def _list_keys_and_statuses(states: Iterable[NodeState]) -> list[tuple[str, NodeStatus]]:
    return [(state.step_key, state.status) for state in states]


def _build_step(step_id: str) -> StepCall:
    # The statuses read the ids and the shape of a graph, not the calls.
    return StepCall(step_id, update_component, (), ())


def _build_loop(
    loop_id: str, *body: Step | FinishCheck, on_limit: OnLimit = OnLimit.STOP
) -> LoopStep:
    return LoopStep(loop_id, LoopInput(), 10, on_limit, body)


def _build_condition(
    condition_id: str, then: tuple[Step, ...], otherwise: tuple[Step, ...]
) -> ConditionStep:
    return ConditionStep(condition_id, Var("is_large"), None, then, otherwise)


def _build_record(
    step_key: str, status: StepStatus, detail: str | None = None, *, item: JsonValue = None
) -> StepRecord:
    return StepRecord(
        step_key=step_key, status=status, started_at=_STARTED_AT, detail=detail, item=item
    )


def _build_raise_gas_graph() -> WorkflowGraph:
    return WorkflowGraph(
        "raise-gas",
        steps=(
            _build_step("load"),
            _build_step("check-gas"),
            _build_loop(
                "raise-loop",
                _build_step("solve"),
                FinishCheck(Output("solve").is_feasible, Output("solve").network),
                _build_step("raise"),
            ),
            _build_step("save"),
        ),
    )


def test_a_node_that_the_run_can_still_reach_answers_not_started(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = (
        _start_workflow("reach")
        .add_step("first", steps.wait_for_release, Var("start"))
        .add_condition(
            "if-positive",
            Output("first") > 0.0,
            then=Branch().add_step("plus", steps.add_one),
            otherwise=Branch(),
        )
        .add_loop_until("count", body=_build_counting_body(steps), max_passes=3)
        .add_step("last", steps.add_one)
    )
    run = workflow.run(project=RUN_PROJECT, start=1.0)

    # Act
    try:
        assert steps.started.wait(timeout=RUN_SECONDS)
        states = run.list_node_statuses()
    finally:
        steps.released.set()

    # Assert
    assert _list_keys_and_statuses(states) == [
        ("first", NodeStatus.RUNNING),
        ("if-positive", NodeStatus.NOT_STARTED),
        ("plus", NodeStatus.NOT_STARTED),
        ("count", NodeStatus.NOT_STARTED),
        ("count/1/add", NodeStatus.NOT_STARTED),
        ("last", NodeStatus.NOT_STARTED),
    ]
    assert get_finished_run(run).get_status().status is WorkflowRunStatus.SUCCEEDED


def test_a_step_after_a_failed_check_answers_not_started(steps: types.ModuleType) -> None:
    # Arrange
    workflow = (
        _start_workflow("check")
        .add_step("first", steps.add_one, Var("start"))
        .add_step("check", steps.check_positive)
        .add_loop_until("count", body=_build_counting_body(steps), max_passes=3)
        .add_step("last", steps.add_one)
    )
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=-5.0))

    # Act
    states = run.list_node_statuses()

    # Assert
    assert [(state.step_key, state.status, state.detail) for state in states] == [
        ("first", NodeStatus.SUCCEEDED, None),
        ("check", NodeStatus.FAILED, "the value -4.0 is not positive"),
        ("count", NodeStatus.NOT_STARTED, None),
        ("count/1/add", NodeStatus.NOT_STARTED, None),
        ("last", NodeStatus.NOT_STARTED, None),
    ]


def test_a_handle_read_from_storage_answers_the_statuses_from_the_graph_that_the_run_stored(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = (
        _start_workflow("stored")
        .add_step("first", steps.add_one, Var("start"))
        .add_loop_until("count", body=_build_counting_body(steps), max_passes=3)
    )
    run_id = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0)).run_id

    # Act
    stored = get_workflow_run(run_id)

    # Assert
    assert _list_keys_and_statuses(stored.list_node_statuses()) == [
        ("first", NodeStatus.SUCCEEDED),
        ("count", NodeStatus.SUCCEEDED),
        ("count/1/add", NodeStatus.SUCCEEDED),
        ("count/2/add", NodeStatus.SUCCEEDED),
    ]
    assert stored.list_pass_statuses() == [
        PassState("count", (1,), NodeStatus.SUCCEEDED),
        PassState("count", (2,), NodeStatus.SUCCEEDED),
    ]


@pytest.mark.parametrize(
    ("start", "plus", "minus"),
    [
        (1.0, NodeStatus.SUCCEEDED, NodeStatus.SKIPPED),
        (-1.0, NodeStatus.SKIPPED, NodeStatus.SUCCEEDED),
    ],
    ids=["then", "otherwise"],
)
def test_a_step_in_the_path_of_a_condition_that_did_not_run_answers_skipped(
    steps: types.ModuleType, start: float, plus: NodeStatus, minus: NodeStatus
) -> None:
    # Arrange
    workflow = (
        _start_workflow("paths")
        .add_step("first", steps.add_one, Var("start"))
        .add_condition(
            "if-positive",
            Var("start") > 0.0,
            then=Branch().add_step("plus", steps.add_one),
            otherwise=Branch().add_step("minus", steps.add_one),
        )
        .add_step("last", steps.add_one)
    )
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=start))

    # Act
    states = run.list_node_statuses()

    # Assert
    assert _list_keys_and_statuses(states) == [
        ("first", NodeStatus.SUCCEEDED),
        ("if-positive", NodeStatus.SUCCEEDED),
        ("plus", plus),
        ("minus", minus),
        ("last", NodeStatus.SUCCEEDED),
    ]


def test_a_step_in_the_path_that_did_not_run_answers_skipped_when_an_empty_path_ends_the_run(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = (
        _start_workflow("paths")
        .add_step("first", steps.add_one, Var("start"))
        .add_condition(
            "if-positive",
            Var("start") > 0.0,
            then=Branch().add_step("plus", steps.add_one),
            otherwise=Branch(),
        )
    )
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=-1.0))

    # Act
    states = run.list_node_statuses()

    # Assert
    assert _list_keys_and_statuses(states) == [
        ("first", NodeStatus.SUCCEEDED),
        ("if-positive", NodeStatus.SUCCEEDED),
        ("plus", NodeStatus.SKIPPED),
    ]


def test_each_pass_of_a_loop_has_its_own_state_with_the_pass_number(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = (
        _start_workflow("count")
        .add_step("first", steps.add_one, Var("start"))
        .add_loop_until("count", body=_build_counting_body(steps), max_passes=3)
        .add_step("last", steps.add_one)
    )
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0, goal=10.0))

    # Act
    states = run.list_node_statuses()

    # Assert
    assert [(state.step_key, state.step_id, state.passes, state.status) for state in states] == [
        ("first", "first", (), NodeStatus.SUCCEEDED),
        ("count", "count", (), NodeStatus.NOT_CONVERGED),
        ("count/1/add", "add", (1,), NodeStatus.SUCCEEDED),
        ("count/2/add", "add", (2,), NodeStatus.SUCCEEDED),
        ("count/3/add", "add", (3,), NodeStatus.SUCCEEDED),
        ("last", "last", (), NodeStatus.NOT_STARTED),
    ]


def test_a_step_in_a_loop_inside_a_loop_has_the_pass_of_each_loop(
    steps: types.ModuleType,
) -> None:
    # Arrange
    outer = (
        LoopBody()
        .add_loop_until("inner", body=_build_counting_body(steps), max_passes=3)
        .add_step("again", steps.add_one)
        .set_finished_when(Output("again") > 4.5, value=Output("again"))
    )
    workflow = (
        _start_workflow("nested")
        .add_step("first", steps.add_one, Var("start"))
        .add_loop_until("outer", body=outer, max_passes=3)
    )
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0))

    # Act
    states = run.list_node_statuses()

    # Assert
    assert [(state.step_key, state.passes, state.status) for state in states] == [
        ("first", (), NodeStatus.SUCCEEDED),
        ("outer", (), NodeStatus.SUCCEEDED),
        ("outer/1/inner", (1,), NodeStatus.SUCCEEDED),
        ("outer/1/inner/1/add", (1, 1), NodeStatus.SUCCEEDED),
        ("outer/1/inner/2/add", (1, 2), NodeStatus.SUCCEEDED),
        ("outer/1/again", (1,), NodeStatus.SUCCEEDED),
        ("outer/2/inner", (2,), NodeStatus.SUCCEEDED),
        ("outer/2/inner/1/add", (2, 1), NodeStatus.SUCCEEDED),
        ("outer/2/again", (2,), NodeStatus.SUCCEEDED),
    ]


def test_a_step_after_the_finished_when_test_of_the_last_pass_answers_skipped(
    steps: types.ModuleType,
) -> None:
    # Arrange
    body = _build_counting_body(steps).add_step("again", steps.add_one)
    workflow = (
        _start_workflow("finish")
        .add_step("first", steps.add_one, Var("start"))
        .add_loop_until("count", body=body, max_passes=5)
        .add_step("last", steps.add_one)
    )
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0, goal=3.5))

    # Act
    states = run.list_node_statuses()

    # Assert
    assert _list_keys_and_statuses(states) == [
        ("first", NodeStatus.SUCCEEDED),
        ("count", NodeStatus.SUCCEEDED),
        ("count/1/add", NodeStatus.SUCCEEDED),
        ("count/1/again", NodeStatus.SUCCEEDED),
        ("count/2/add", NodeStatus.SUCCEEDED),
        ("count/2/again", NodeStatus.SKIPPED),
        ("last", NodeStatus.SUCCEEDED),
    ]


def test_a_condition_in_the_last_pass_of_a_loop_at_its_pass_limit_answers_succeeded(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = (
        _start_workflow("limit")
        .add_step("first", steps.add_one, Var("start"))
        .add_loop_until(
            "count", body=_add_halving_condition(_build_counting_body(steps), steps), max_passes=2
        )
        .add_step("last", steps.add_one)
    )
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=-1.0, goal=10.0))

    # Act
    states = run.list_node_statuses()

    # Assert
    assert _list_keys_and_statuses(states) == [
        ("first", NodeStatus.SUCCEEDED),
        ("count", NodeStatus.NOT_CONVERGED),
        ("count/1/add", NodeStatus.SUCCEEDED),
        ("count/1/if-large", NodeStatus.SUCCEEDED),
        ("count/1/halve", NodeStatus.SKIPPED),
        ("count/2/add", NodeStatus.SUCCEEDED),
        ("count/2/if-large", NodeStatus.SUCCEEDED),
        ("count/2/halve", NodeStatus.SKIPPED),
        ("last", NodeStatus.NOT_STARTED),
    ]


def test_a_loop_whose_finished_when_test_comes_first_answers_the_pass_that_the_test_ended(
    steps: types.ModuleType,
) -> None:
    # Arrange
    body = LoopBody().set_finished_when(LoopInput() > 0.5, value=LoopInput())
    body = _add_halving_condition(body.add_step("add", steps.add_one, LoopInput()), steps)
    workflow = (
        _start_workflow("test-first")
        .add_step("first", steps.add_one, Var("start"))
        .add_loop_until("count", body=body, max_passes=5)
        .add_step("last", steps.add_one)
    )
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=-1.0))

    # Act
    states = run.list_node_statuses()

    # Assert
    assert [(state.step_key, state.passes, state.status) for state in states] == [
        ("first", (), NodeStatus.SUCCEEDED),
        ("count", (), NodeStatus.SUCCEEDED),
        ("count/1/add", (1,), NodeStatus.SUCCEEDED),
        ("count/1/if-large", (1,), NodeStatus.SUCCEEDED),
        ("count/1/halve", (1,), NodeStatus.SKIPPED),
        ("count/2/add", (2,), NodeStatus.SKIPPED),
        ("count/2/if-large", (2,), NodeStatus.SKIPPED),
        ("count/2/halve", (2,), NodeStatus.SKIPPED),
        ("last", (), NodeStatus.SUCCEEDED),
    ]


def test_a_loop_in_its_second_pass_answers_each_pass_and_the_rest_of_the_pass_as_not_started() -> (
    None
):
    # Arrange
    records = [
        _build_record("load", StepStatus.SUCCEEDED),
        _build_record("check-gas", StepStatus.SUCCEEDED),
        _build_record("raise-loop", StepStatus.RUNNING),
        _build_record("raise-loop/1/solve", StepStatus.INFEASIBLE, "the load exceeds the supply"),
        _build_record("raise-loop/1/raise", StepStatus.SUCCEEDED),
        _build_record("raise-loop/2/solve", StepStatus.RUNNING),
    ]

    # Act
    states = list_node_statuses(_build_raise_gas_graph(), records, WorkflowRunStatus.RUNNING)

    # Assert
    assert states == [
        NodeState("load", "load", (), NodeStatus.SUCCEEDED),
        NodeState("check-gas", "check-gas", (), NodeStatus.SUCCEEDED),
        NodeState("raise-loop", "raise-loop", (), NodeStatus.RUNNING),
        NodeState(
            "raise-loop/1/solve",
            "solve",
            (1,),
            NodeStatus.INFEASIBLE,
            "the load exceeds the supply",
        ),
        NodeState("raise-loop/1/raise", "raise", (1,), NodeStatus.SUCCEEDED),
        NodeState("raise-loop/2/solve", "solve", (2,), NodeStatus.RUNNING),
        NodeState("raise-loop/2/raise", "raise", (2,), NodeStatus.NOT_STARTED),
        NodeState("save", "save", (), NodeStatus.NOT_STARTED),
    ]


def test_a_path_answers_skipped_while_the_other_path_of_its_condition_runs() -> None:
    # Arrange
    graph = WorkflowGraph(
        "paths",
        steps=(
            _build_step("first"),
            _build_condition("if-large", (_build_step("plus"),), (_build_step("minus"),)),
            _build_step("last"),
        ),
    )
    records = [
        _build_record("first", StepStatus.SUCCEEDED),
        _build_record("minus", StepStatus.RUNNING),
    ]

    # Act
    states = list_node_statuses(graph, records, WorkflowRunStatus.RUNNING)

    # Assert
    assert _list_keys_and_statuses(states) == [
        ("first", NodeStatus.SUCCEEDED),
        ("if-large", NodeStatus.SUCCEEDED),
        ("plus", NodeStatus.SKIPPED),
        ("minus", NodeStatus.RUNNING),
        ("last", NodeStatus.NOT_STARTED),
    ]


def test_a_loop_and_a_condition_in_a_path_that_did_not_run_answer_skipped() -> None:
    # Arrange
    skipped = (
        _build_loop("count", _build_step("add"), FinishCheck(Output("add") > 3.0, Output("add"))),
        _build_condition("if-small", (_build_step("halve"),), ()),
    )
    graph = WorkflowGraph(
        "paths",
        steps=(
            _build_step("first"),
            _build_condition("if-large", skipped, (_build_step("minus"),)),
        ),
    )
    records = [
        _build_record("first", StepStatus.SUCCEEDED),
        _build_record("minus", StepStatus.SUCCEEDED),
    ]

    # Act
    states = list_node_statuses(graph, records, WorkflowRunStatus.SUCCEEDED)

    # Assert
    assert [(state.step_key, state.passes, state.status) for state in states] == [
        ("first", (), NodeStatus.SUCCEEDED),
        ("if-large", (), NodeStatus.SUCCEEDED),
        ("count", (), NodeStatus.SKIPPED),
        ("count/1/add", (1,), NodeStatus.SKIPPED),
        ("if-small", (), NodeStatus.SKIPPED),
        ("halve", (), NodeStatus.SKIPPED),
        ("minus", (), NodeStatus.SUCCEEDED),
    ]


def test_a_condition_that_the_run_went_past_took_the_path_that_can_run_with_no_record() -> None:
    # Arrange
    inner = _build_condition("if-small", (_build_step("halve"),), ())
    graph = WorkflowGraph(
        "paths",
        steps=(
            _build_step("first"),
            _build_condition("if-large", (inner,), (_build_step("minus"),)),
            _build_step("last"),
        ),
    )
    records = [
        _build_record("first", StepStatus.SUCCEEDED),
        _build_record("last", StepStatus.RUNNING),
    ]

    # Act
    states = list_node_statuses(graph, records, WorkflowRunStatus.RUNNING)

    # Assert
    assert _list_keys_and_statuses(states) == [
        ("first", NodeStatus.SUCCEEDED),
        ("if-large", NodeStatus.SUCCEEDED),
        ("if-small", NodeStatus.SUCCEEDED),
        ("halve", NodeStatus.SKIPPED),
        ("minus", NodeStatus.SKIPPED),
        ("last", NodeStatus.RUNNING),
    ]


def test_a_path_with_no_record_in_a_pass_before_the_last_pass_answers_skipped() -> None:
    # Arrange
    body = (
        _build_step("add"),
        FinishCheck(Output("add") > 3.0, Output("add")),
        _build_condition("if-large", (_build_step("halve"),), ()),
    )
    graph = WorkflowGraph("count", steps=(_build_loop("count", *body),))
    records = [
        _build_record("count", StepStatus.RUNNING),
        _build_record("count/1/add", StepStatus.SUCCEEDED),
        _build_record("count/2/add", StepStatus.RUNNING),
    ]

    # Act
    states = list_node_statuses(graph, records, WorkflowRunStatus.RUNNING)

    # Assert
    assert _list_keys_and_statuses(states) == [
        ("count", NodeStatus.RUNNING),
        ("count/1/add", NodeStatus.SUCCEEDED),
        ("count/1/if-large", NodeStatus.SUCCEEDED),
        ("count/1/halve", NodeStatus.SKIPPED),
        ("count/2/add", NodeStatus.RUNNING),
        ("count/2/if-large", NodeStatus.NOT_STARTED),
        ("count/2/halve", NodeStatus.NOT_STARTED),
    ]


def test_the_rest_of_a_pass_that_a_loop_inside_it_stopped_answers_not_started() -> None:
    # Arrange
    inner = _build_loop(
        "inner",
        _build_step("add"),
        FinishCheck(Output("add") > 3.0, Output("add")),
        _build_condition("if-small", (_build_step("quarter"),), ()),
    )
    outer = _build_loop(
        "outer",
        inner,
        FinishCheck(Output("inner") > 3.0, Output("inner")),
        _build_condition("if-large", (_build_step("halve"),), ()),
    )
    records = [
        _build_record("outer", StepStatus.NOT_CONVERGED),
        _build_record("outer/1/inner", StepStatus.NOT_CONVERGED),
        _build_record("outer/1/inner/1/add", StepStatus.SUCCEEDED),
        _build_record("outer/1/inner/2/add", StepStatus.SUCCEEDED),
    ]

    # Act
    states = list_node_statuses(
        WorkflowGraph("nested", steps=(outer,)), records, WorkflowRunStatus.NOT_CONVERGED
    )

    # Assert
    assert _list_keys_and_statuses(states) == [
        ("outer", NodeStatus.NOT_CONVERGED),
        ("outer/1/inner", NodeStatus.NOT_CONVERGED),
        ("outer/1/inner/1/add", NodeStatus.SUCCEEDED),
        ("outer/1/inner/1/if-small", NodeStatus.SUCCEEDED),
        ("outer/1/inner/1/quarter", NodeStatus.SKIPPED),
        ("outer/1/inner/2/add", NodeStatus.SUCCEEDED),
        ("outer/1/inner/2/if-small", NodeStatus.SUCCEEDED),
        ("outer/1/inner/2/quarter", NodeStatus.SKIPPED),
        ("outer/1/if-large", NodeStatus.NOT_STARTED),
        ("outer/1/halve", NodeStatus.NOT_STARTED),
    ]


def test_a_continue_loop_at_its_own_pass_limit_lets_the_pass_around_it_run_to_its_end() -> None:
    # Arrange
    inner = _build_loop(
        "inner",
        _build_step("add"),
        FinishCheck(Output("add") > 3.0, Output("add")),
        on_limit=OnLimit.CONTINUE,
    )
    outer = _build_loop(
        "outer",
        inner,
        FinishCheck(Output("inner").converged, Output("inner").value),
        _build_condition("if-large", (_build_step("halve"),), ()),
    )
    records = [
        _build_record("outer", StepStatus.NOT_CONVERGED),
        _build_record("outer/1/inner", StepStatus.NOT_CONVERGED),
        _build_record("outer/1/inner/1/add", StepStatus.SUCCEEDED),
    ]

    # Act
    states = list_node_statuses(
        WorkflowGraph("nested", steps=(outer,)), records, WorkflowRunStatus.NOT_CONVERGED
    )

    # Assert
    assert _list_keys_and_statuses(states)[-2:] == [
        ("outer/1/if-large", NodeStatus.SUCCEEDED),
        ("outer/1/halve", NodeStatus.SKIPPED),
    ]


def test_a_continue_loop_passes_on_the_stop_of_a_loop_inside_it() -> None:
    # Arrange
    deep = _build_loop("deep", _build_step("add"), FinishCheck(Output("add") > 3.0, Output("add")))
    middle = _build_loop(
        "middle", deep, FinishCheck(Output("deep") > 3.0, Output("deep")), on_limit=OnLimit.CONTINUE
    )
    outer = _build_loop(
        "outer",
        middle,
        FinishCheck(Output("middle").converged, Output("middle").value),
        _build_condition("if-large", (_build_step("halve"),), ()),
    )
    records = [
        _build_record("outer", StepStatus.NOT_CONVERGED),
        _build_record("outer/1/middle", StepStatus.NOT_CONVERGED),
        _build_record("outer/1/middle/1/deep", StepStatus.NOT_CONVERGED),
        _build_record("outer/1/middle/1/deep/1/add", StepStatus.SUCCEEDED),
    ]

    # Act
    states = list_node_statuses(
        WorkflowGraph("nested", steps=(outer,)), records, WorkflowRunStatus.NOT_CONVERGED
    )

    # Assert
    assert _list_keys_and_statuses(states)[-2:] == [
        ("outer/1/if-large", NodeStatus.NOT_STARTED),
        ("outer/1/halve", NodeStatus.NOT_STARTED),
    ]


def test_a_loop_over_a_list_passes_on_the_stop_of_a_loop_inside_it() -> None:
    # Arrange
    deep = _build_loop("deep", _build_step("add"), FinishCheck(Output("add") > 3.0, Output("add")))
    middle = ForEachStep("middle", LoopInput(), Output("first"), (deep,))
    condition = _build_condition("if-large", (_build_step("halve"),), ())
    outer = ForEachStep("outer", LoopInput(), Output("first"), (middle, condition))
    records = [
        _build_record("outer", StepStatus.NOT_CONVERGED),
        _build_record("outer/1", StepStatus.NOT_CONVERGED),
        _build_record("outer/1/middle", StepStatus.NOT_CONVERGED),
        _build_record("outer/1/middle/1", StepStatus.NOT_CONVERGED),
        _build_record("outer/1/middle/1/deep", StepStatus.NOT_CONVERGED),
        _build_record("outer/1/middle/1/deep/1", StepStatus.SUCCEEDED),
        _build_record("outer/1/middle/1/deep/1/add", StepStatus.SUCCEEDED),
    ]

    # Act
    states = list_node_statuses(
        WorkflowGraph("nested", steps=(outer,)), records, WorkflowRunStatus.NOT_CONVERGED
    )

    # Assert
    assert _list_keys_and_statuses(states)[-2:] == [
        ("outer/1/if-large", NodeStatus.NOT_STARTED),
        ("outer/1/halve", NodeStatus.NOT_STARTED),
    ]


def test_a_condition_in_either_path_answers_succeeded_when_the_records_cannot_show_the_path() -> (
    None
):
    # Arrange
    inner = _build_condition("if-small", (_build_step("halve"),), ())
    graph = WorkflowGraph(
        "paths",
        steps=(
            _build_step("first"),
            _build_condition("if-large", (inner,), ()),
            _build_step("last"),
        ),
    )
    records = [
        _build_record("first", StepStatus.SUCCEEDED),
        _build_record("last", StepStatus.SUCCEEDED),
    ]

    # Act
    states = list_node_statuses(graph, records, WorkflowRunStatus.SUCCEEDED)

    # Assert
    assert _list_keys_and_statuses(states) == [
        ("first", NodeStatus.SUCCEEDED),
        ("if-large", NodeStatus.SUCCEEDED),
        ("if-small", NodeStatus.SUCCEEDED),
        ("halve", NodeStatus.SKIPPED),
        ("last", NodeStatus.SUCCEEDED),
    ]


def test_each_status_of_a_step_record_is_a_node_status() -> None:
    assert {status.value for status in StepStatus} <= {status.value for status in NodeStatus}


def test_each_pass_answers_infeasible_with_its_reason_until_the_pass_that_the_test_ended(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = (
        _start_workflow("raise-supply")
        .add_step("first", steps.add_one, Var("start"))
        .add_loop_until("raise-loop", body=_build_supply_body(steps), max_passes=10)
        .add_step("last", steps.add_one)
    )
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0))

    # Act
    states = run.list_pass_statuses()

    # Assert
    assert states == [
        *(
            PassState(
                "raise-loop",
                (number,),
                NodeStatus.INFEASIBLE,
                f"the supply {float(number)} is below the load 5.0",
            )
            for number in range(1, 5)
        ),
        PassState("raise-loop", (5,), NodeStatus.SUCCEEDED),
    ]


def test_a_pass_answers_the_status_and_the_reason_of_its_own_row() -> None:
    # Arrange
    records = [
        _build_record("raise-loop", StepStatus.RUNNING),
        _build_record("raise-loop/1", StepStatus.INFEASIBLE, "the load exceeds the supply"),
        _build_record("raise-loop/1/solve", StepStatus.SUCCEEDED),
        _build_record("raise-loop/1/raise", StepStatus.SUCCEEDED),
        _build_record("raise-loop/2", StepStatus.RUNNING),
        _build_record("raise-loop/2/solve", StepStatus.SUCCEEDED),
        _build_record("raise-loop/2/raise", StepStatus.SUCCEEDED),
    ]

    # Act
    states = list_pass_statuses(_build_raise_gas_graph(), records, WorkflowRunStatus.RUNNING)

    # Assert
    assert states == [
        PassState("raise-loop", (1,), NodeStatus.INFEASIBLE, "the load exceeds the supply"),
        PassState("raise-loop", (2,), NodeStatus.RUNNING),
    ]


def test_a_pass_with_a_failed_node_answers_failed_with_its_reason(
    steps: types.ModuleType,
) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("add", steps.add_one, LoopInput())
        .add_step("check", steps.check_positive)
        .set_finished_when(Output("check") > Var("goal"), value=Output("check"))
    )
    workflow = (
        _start_workflow("check")
        .add_step("first", steps.add_one, Var("start"))
        .add_loop_until("count", body=body, max_passes=3)
    )
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=-5.0))

    # Act
    states = run.list_pass_statuses()

    # Assert
    assert states == [
        PassState("count", (1,), NodeStatus.FAILED, "the value -3.0 is not positive"),
    ]


def test_a_pass_of_a_loop_that_failed_before_the_pass_ran_answers_not_started(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = (
        Workflow("zero-limit")
        .add_variable("start", float)
        .add_variable("limit", int)
        .add_variable("goal", float, default=2.5)
        .add_step("first", steps.add_one, Var("start"))
        .add_loop_until("count", body=_build_counting_body(steps), max_passes=Var("limit"))
    )
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0, limit=0))

    # Act
    states = run.list_pass_statuses()

    # Assert
    assert states == [PassState("count", (1,), NodeStatus.NOT_STARTED)]
    loop = next(node for node in run.list_node_statuses() if node.step_key == "count")
    assert (loop.status, loop.detail) == (
        NodeStatus.FAILED,
        "the loop 'count' has the pass limit 0, and a loop runs one pass or more",
    )


def test_the_last_pass_of_a_loop_whose_finished_when_test_failed_answers_failed_with_its_reason(
    steps: types.ModuleType,
) -> None:
    # Arrange
    added = Output("add")
    body = (
        LoopBody()
        .add_step("add", steps.add_one, LoopInput())
        .set_finished_when(added / (added - 3.0) > 100.0, value=added)
    )
    workflow = (
        _start_workflow("divide")
        .add_step("first", steps.add_one, Var("start"))
        .add_loop_until("count", body=body, max_passes=5)
    )
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0))

    # Act
    states = run.list_pass_statuses()

    # Assert
    assert [(state.passes, state.status) for state in states] == [
        ((1,), NodeStatus.SUCCEEDED),
        ((2,), NodeStatus.FAILED),
    ]
    assert "divides by zero in the pass 'count/2'" in (states[-1].detail or "")


def test_a_pass_answers_the_reason_of_its_first_infeasible_step(steps: types.ModuleType) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("solve-gas", steps.try_supply, LoopInput())
        .add_step("raise", steps.add_one, Output("solve-gas").supply)
        .add_step("solve-coal", steps.try_supply, Output("raise"))
        .set_finished_when(Output("solve-coal").is_feasible, value=Output("raise"))
        .add_step("next", steps.add_one, Output("raise"))
    )
    workflow = (
        _start_workflow("order")
        .add_step("first", steps.add_one, Var("start"))
        .add_loop_until("count", body=body, max_passes=5)
    )
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0))

    # Act
    states = run.list_pass_statuses()

    # Assert
    assert states[0] == PassState(
        "count", (1,), NodeStatus.INFEASIBLE, "the supply 1.0 is below the load 5.0"
    )


def test_a_pass_that_a_cancel_stopped_before_its_end_answers_cancelled_over_an_infeasible_step(
    steps: types.ModuleType,
) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("solve", steps.try_supply, LoopInput())
        .add_step("hold", steps.wait_for_release, LoopInput())
        .set_finished_when(Output("hold") > 10.0, value=Output("hold"))
        .add_step("raise", steps.add_one)
    )
    workflow = (
        _start_workflow("cancel")
        .add_step("first", steps.add_one, Var("start"))
        .add_loop_until("raise-loop", body=body, max_passes=5)
    )
    run = workflow.run(project=RUN_PROJECT, start=1.0)
    try:
        assert steps.started.wait(timeout=RUN_SECONDS)
        run.cancel()
    finally:
        steps.released.set()
    get_finished_run(run)

    # Act
    states = run.list_pass_statuses()

    # Assert
    assert states == [PassState("raise-loop", (1,), NodeStatus.CANCELLED)]


def test_a_pass_that_a_loop_inside_it_stopped_answers_not_converged(
    steps: types.ModuleType,
) -> None:
    # Arrange
    outer = (
        LoopBody()
        .add_loop_until("inner", body=_build_counting_body(steps), max_passes=2)
        .add_step("again", steps.add_one)
        .set_finished_when(Output("again") > 100.0, value=Output("again"))
    )
    workflow = (
        _start_workflow("nested")
        .add_step("first", steps.add_one, Var("start"))
        .add_loop_until("outer", body=outer, max_passes=3)
    )
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0, goal=10.0))

    # Act
    states = run.list_pass_statuses()

    # Assert
    assert states == [
        PassState("outer", (1,), NodeStatus.NOT_CONVERGED),
        PassState("outer/1/inner", (1, 1), NodeStatus.SUCCEEDED),
        PassState("outer/1/inner", (1, 2), NodeStatus.SUCCEEDED),
    ]


def test_a_pass_answers_from_its_own_nodes_and_not_from_the_passes_of_a_loop_inside_it(
    steps: types.ModuleType,
) -> None:
    # Arrange
    outer = (
        LoopBody()
        .add_loop_until("inner", body=_build_supply_body(steps), max_passes=3)
        .add_step("again", steps.add_one, Output("inner"))
        .set_finished_when(Output("again") > 5.5, value=Output("again"))
    )
    workflow = (
        _start_workflow("nested")
        .add_step("first", steps.add_one, Var("start"))
        .add_loop_until("outer", body=outer, max_passes=3)
    )
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=3.0))

    # Act
    states = run.list_pass_statuses()

    # Assert
    assert states == [
        PassState("outer", (1,), NodeStatus.SUCCEEDED),
        PassState(
            "outer/1/inner", (1, 1), NodeStatus.INFEASIBLE, "the supply 4.0 is below the load 5.0"
        ),
        PassState("outer/1/inner", (1, 2), NodeStatus.SUCCEEDED),
    ]


def test_a_pass_of_a_loop_in_a_path_that_did_not_run_answers_skipped(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = (
        _start_workflow("paths")
        .add_step("first", steps.add_one, Var("start"))
        .add_condition(
            "if-positive",
            Var("start") > 0.0,
            then=Branch().add_loop_until("count", body=_build_counting_body(steps), max_passes=3),
            otherwise=Branch().add_step("minus", steps.add_one),
        )
    )
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=-1.0))

    # Act
    states = run.list_pass_statuses()

    # Assert
    assert states == [PassState("count", (1,), NodeStatus.SKIPPED)]


def test_a_loop_over_a_list_that_has_not_started_answers_its_body_for_pass_1_and_no_pass() -> None:
    # Arrange
    years = ForEachStep("years", LoopInput(), Output("first"), (_build_step("cut-year"),))
    finished = FinishCheck(Var("is_done"), LoopInput())
    graph = WorkflowGraph(
        "outer", steps=(_build_loop("outer", _build_step("first"), years, finished),)
    )
    records = [
        _build_record("outer", StepStatus.RUNNING),
        _build_record("outer/1", StepStatus.RUNNING),
        _build_record("outer/1/first", StepStatus.SUCCEEDED),
    ]

    # Act
    nodes = list_node_statuses(graph, records, WorkflowRunStatus.RUNNING)
    passes = list_pass_statuses(graph, records, WorkflowRunStatus.RUNNING)

    # Assert
    assert _list_keys_and_statuses(nodes) == [
        ("outer", NodeStatus.RUNNING),
        ("outer/1/first", NodeStatus.SUCCEEDED),
        ("outer/1/years", NodeStatus.NOT_STARTED),
        ("outer/1/years/1/cut-year", NodeStatus.NOT_STARTED),
    ]
    assert passes == [PassState("outer", (1,), NodeStatus.RUNNING)]


def test_a_loop_over_a_list_in_a_path_that_did_not_run_answers_its_body_skipped_and_no_pass() -> (
    None
):
    # Arrange
    years = ForEachStep("years", LoopInput(), Output("first"), (_build_step("cut-year"),))
    condition = _build_condition("check", then=(_build_step("then-step"),), otherwise=(years,))
    graph = WorkflowGraph("paths", steps=(_build_step("first"), condition))
    records = [
        _build_record("first", StepStatus.SUCCEEDED),
        _build_record("then-step", StepStatus.SUCCEEDED),
    ]

    # Act
    nodes = list_node_statuses(graph, records, WorkflowRunStatus.SUCCEEDED)
    passes = list_pass_statuses(graph, records, WorkflowRunStatus.SUCCEEDED)

    # Assert
    assert _list_keys_and_statuses(nodes)[-2:] == [
        ("years", NodeStatus.SKIPPED),
        ("years/1/cut-year", NodeStatus.SKIPPED),
    ]
    assert passes == []


def test_each_pass_of_a_loop_over_a_list_answers_the_item_of_its_row() -> None:
    # Arrange
    years = ForEachStep("years", LoopInput(), Output("first"), (_build_step("cut-year"),))
    graph = WorkflowGraph("years", steps=(_build_step("first"), years))
    records = [
        _build_record("first", StepStatus.SUCCEEDED),
        _build_record("years", StepStatus.RUNNING),
        _build_record("years/1", StepStatus.SUCCEEDED, item=2025),
        _build_record("years/1/cut-year", StepStatus.SUCCEEDED),
        _build_record("years/2", StepStatus.RUNNING, item=2026),
        _build_record("years/2/cut-year", StepStatus.RUNNING),
    ]

    # Act
    passes = list_pass_statuses(graph, records, WorkflowRunStatus.RUNNING)

    # Assert
    assert passes == [
        PassState("years", (1,), NodeStatus.SUCCEEDED, item=2025),
        PassState("years", (2,), NodeStatus.RUNNING, item=2026),
    ]


def test_a_loop_over_a_list_that_failed_before_its_first_pass_answers_no_pass() -> None:
    # Arrange
    years = ForEachStep("years", LoopInput(), Output("first"), (_build_step("cut-year"),))
    graph = WorkflowGraph("years", steps=(_build_step("first"), years))
    records = [
        _build_record("first", StepStatus.SUCCEEDED),
        _build_record("years", StepStatus.FAILED),
    ]

    # Act
    nodes = list_node_statuses(graph, records, WorkflowRunStatus.FAILED)
    passes = list_pass_statuses(graph, records, WorkflowRunStatus.FAILED)

    # Assert
    assert _list_keys_and_statuses(nodes)[1:] == [
        ("years", NodeStatus.FAILED),
        ("years/1/cut-year", NodeStatus.NOT_STARTED),
    ]
    assert passes == []


def _build_reused_years_graph() -> WorkflowGraph:
    """A loop over a list whose pass holds a condition and a loop_until."""
    condition = _build_condition("if-2032", (_build_step("raise"),), ())
    inner = _build_loop("inner", _build_step("add"), FinishCheck(Var("is_done"), LoopInput()))
    body = (_build_step("cut-year"), condition, inner, _build_step("solve"))
    years = ForEachStep("years", LoopInput(), Output("first"), body)
    return WorkflowGraph("years", steps=(_build_step("first"), years))


def _build_records_of_a_run_from_pass_2() -> list[StepRecord]:
    return [
        _build_record("first", StepStatus.REUSED),
        _build_record("years", StepStatus.SUCCEEDED),
        _build_record("years/1", StepStatus.REUSED, item=2025),
        _build_record("years/2", StepStatus.SUCCEEDED, item=2026),
        _build_record("years/2/cut-year", StepStatus.SUCCEEDED),
        _build_record("years/2/inner", StepStatus.SUCCEEDED),
        _build_record("years/2/inner/1", StepStatus.SUCCEEDED),
        _build_record("years/2/inner/1/add", StepStatus.SUCCEEDED),
        _build_record("years/2/solve", StepStatus.SUCCEEDED),
    ]


def test_each_node_of_a_reused_pass_answers_reused() -> None:
    # Act
    nodes = list_node_statuses(
        _build_reused_years_graph(),
        _build_records_of_a_run_from_pass_2(),
        WorkflowRunStatus.SUCCEEDED,
    )

    # Assert
    assert _list_keys_and_statuses(nodes) == [
        ("first", NodeStatus.REUSED),
        ("years", NodeStatus.SUCCEEDED),
        ("years/1/cut-year", NodeStatus.REUSED),
        ("years/1/if-2032", NodeStatus.REUSED),
        ("years/1/raise", NodeStatus.REUSED),
        ("years/1/inner", NodeStatus.REUSED),
        ("years/1/inner/1/add", NodeStatus.REUSED),
        ("years/1/solve", NodeStatus.REUSED),
        ("years/2/cut-year", NodeStatus.SUCCEEDED),
        ("years/2/if-2032", NodeStatus.SUCCEEDED),
        ("years/2/raise", NodeStatus.SKIPPED),
        ("years/2/inner", NodeStatus.SUCCEEDED),
        ("years/2/inner/1/add", NodeStatus.SUCCEEDED),
        ("years/2/solve", NodeStatus.SUCCEEDED),
    ]


def test_a_reused_pass_answers_reused_with_its_item_and_each_pass_of_a_loop_inside_it_reused() -> (
    None
):
    # Act
    passes = list_pass_statuses(
        _build_reused_years_graph(),
        _build_records_of_a_run_from_pass_2(),
        WorkflowRunStatus.SUCCEEDED,
    )

    # Assert
    assert passes == [
        PassState("years", (1,), NodeStatus.REUSED, item=2025),
        PassState("years/1/inner", (1, 1), NodeStatus.REUSED),
        PassState("years", (2,), NodeStatus.SUCCEEDED, item=2026),
        PassState("years/2/inner", (2, 1), NodeStatus.SUCCEEDED),
    ]


def test_each_node_of_a_reused_loop_over_a_list_answers_reused_and_the_loop_no_pass() -> None:
    # Arrange
    records = [
        _build_record("first", StepStatus.REUSED),
        _build_record("years", StepStatus.REUSED),
    ]

    # Act
    nodes = list_node_statuses(_build_reused_years_graph(), records, WorkflowRunStatus.SUCCEEDED)
    passes = list_pass_statuses(_build_reused_years_graph(), records, WorkflowRunStatus.SUCCEEDED)

    # Assert
    assert {status for _, status in _list_keys_and_statuses(nodes)} == {NodeStatus.REUSED}
    assert passes == []


def test_each_node_of_a_reused_loop_until_answers_reused_and_its_pass_1_reused() -> None:
    # Arrange
    records = [
        _build_record("load", StepStatus.REUSED),
        _build_record("check-gas", StepStatus.REUSED),
        _build_record("raise-loop", StepStatus.REUSED),
        _build_record("save", StepStatus.SUCCEEDED),
    ]

    # Act
    nodes = list_node_statuses(_build_raise_gas_graph(), records, WorkflowRunStatus.SUCCEEDED)
    passes = list_pass_statuses(_build_raise_gas_graph(), records, WorkflowRunStatus.SUCCEEDED)

    # Assert
    assert _list_keys_and_statuses(nodes) == [
        ("load", NodeStatus.REUSED),
        ("check-gas", NodeStatus.REUSED),
        ("raise-loop", NodeStatus.REUSED),
        ("raise-loop/1/solve", NodeStatus.REUSED),
        ("raise-loop/1/raise", NodeStatus.REUSED),
        ("save", NodeStatus.SUCCEEDED),
    ]
    assert passes == [PassState("raise-loop", (1,), NodeStatus.REUSED)]


def test_a_pass_of_a_loop_that_has_not_started_answers_not_started(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = (
        _start_workflow("check")
        .add_step("first", steps.add_one, Var("start"))
        .add_step("check", steps.check_positive)
        .add_loop_until("count", body=_build_counting_body(steps), max_passes=3)
    )
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=-5.0))

    # Act
    states = run.list_pass_statuses()

    # Assert
    assert states == [PassState("count", (1,), NodeStatus.NOT_STARTED)]


def test_a_pass_that_the_finished_when_test_ended_before_its_first_step_answers_succeeded(
    steps: types.ModuleType,
) -> None:
    # Arrange
    body = LoopBody().set_finished_when(LoopInput() > 0.5, value=LoopInput())
    body = _add_halving_condition(body.add_step("add", steps.add_one, LoopInput()), steps)
    workflow = (
        _start_workflow("test-first")
        .add_step("first", steps.add_one, Var("start"))
        .add_loop_until("count", body=body, max_passes=5)
    )
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=-1.0))

    # Act
    states = run.list_pass_statuses()

    # Assert
    assert states == [
        PassState("count", (1,), NodeStatus.SUCCEEDED),
        PassState("count", (2,), NodeStatus.SUCCEEDED),
    ]


def _keep_started_handle(run: WorkflowRun) -> WorkflowRun:
    return run


def _get_handle_by_run_id(run: WorkflowRun) -> WorkflowRun:
    return get_workflow_run(run.run_id)


_EACH_HANDLE = pytest.mark.parametrize(
    "get_handle", [_keep_started_handle, _get_handle_by_run_id], ids=["started", "by-run-id"]
)


@_EACH_HANDLE
def test_a_run_answers_the_status_of_each_node_and_each_pass(
    steps: types.ModuleType, get_handle: Callable[[WorkflowRun], WorkflowRun]
) -> None:
    # Arrange
    workflow = (
        _start_workflow("raise-supply")
        .add_step("first", steps.add_one, Var("start"))
        .add_loop_until("raise-loop", body=_build_supply_body(steps), max_passes=10)
        .add_condition(
            "if-large",
            Output("raise-loop") > 100.0,
            then=Branch().add_step("halve", steps.add_one),
            otherwise=Branch(),
        )
    )
    run = get_handle(get_finished_run(workflow.run(project=RUN_PROJECT, start=2.0)))
    first_pass_reason = "the supply 3.0 is below the load 5.0"
    second_pass_reason = "the supply 4.0 is below the load 5.0"

    # Act
    node_states = run.list_node_statuses()
    pass_states = run.list_pass_statuses()

    # Assert
    assert node_states == [
        NodeState("first", "first", (), NodeStatus.SUCCEEDED),
        NodeState("raise-loop", "raise-loop", (), NodeStatus.SUCCEEDED),
        NodeState("raise-loop/1/solve", "solve", (1,), NodeStatus.INFEASIBLE, first_pass_reason),
        NodeState("raise-loop/1/raise", "raise", (1,), NodeStatus.SUCCEEDED),
        NodeState("raise-loop/2/solve", "solve", (2,), NodeStatus.INFEASIBLE, second_pass_reason),
        NodeState("raise-loop/2/raise", "raise", (2,), NodeStatus.SUCCEEDED),
        NodeState("raise-loop/3/solve", "solve", (3,), NodeStatus.SUCCEEDED),
        NodeState("raise-loop/3/raise", "raise", (3,), NodeStatus.SKIPPED),
        NodeState("if-large", "if-large", (), NodeStatus.SUCCEEDED),
        NodeState("halve", "halve", (), NodeStatus.SKIPPED),
    ]
    assert pass_states == [
        PassState("raise-loop", (1,), NodeStatus.INFEASIBLE, first_pass_reason),
        PassState("raise-loop", (2,), NodeStatus.INFEASIBLE, second_pass_reason),
        PassState("raise-loop", (3,), NodeStatus.SUCCEEDED),
    ]


def test_a_run_read_by_id_whose_stored_code_is_gone_raises_the_parser_error_for_its_statuses(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _start_workflow("first").add_step("first", steps.add_one, Var("start"))
    started = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0))
    code_hash = get_workflow_run_store().get(started.run_id).request.code_hash
    get_object_store().discard(ObjectKey(f"workflow-code/{code_hash}.py"))
    run = get_workflow_run(started.run_id)

    # Act / Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    with pytest.raises(StoredModuleNotFoundError, match="holds no module under the run's code"):
        run.list_node_statuses()
    with pytest.raises(StoredModuleNotFoundError, match="holds no module under the run's code"):
        run.list_pass_statuses()


def test_a_loop_whose_body_holds_no_step_answers_the_state_of_each_pass_row(
    steps: types.ModuleType,
) -> None:
    """Such a loop waits for its condition, and each pass passes its input on. A pass of it
    runs no step, so it has no node, and its row answers for it."""
    # Arrange
    body = LoopBody().set_finished_when(LoopInput() > Var("goal"), value=LoopInput())
    workflow = (
        _start_workflow("waiting")
        .add_step("first", steps.add_one, Var("start"))
        .add_loop_until("wait", body=body, max_passes=3)
    )
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=-5.0))

    # Act
    passes = run.list_pass_statuses()

    # Assert
    assert passes == [PassState("wait", (number,), NodeStatus.SUCCEEDED) for number in (1, 2, 3)]
