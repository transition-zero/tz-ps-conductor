from __future__ import annotations

import importlib
import types
from collections.abc import Callable

import pytest
from tz_ps_models import StepStatus, WorkflowRunStatus
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_workflow import (
    LoopBody,
    LoopInput,
    LoopItem,
    LoopResult,
    OnLimit,
    Output,
    StepOutputNotRecordedError,
    Var,
    Workflow,
)

_KEPT_STEPS = """\
import math

from tz_ps_workflow import Recovery, step


@step(name="kept.list_amounts", version=1, recovery=Recovery.RECOMPUTE)
def list_amounts(value: float, amounts: list[int]) -> tuple[int, ...]:
    return tuple(amounts)


@step(name="kept.add", version=1)
def add(value: float, amount: int) -> float:
    return value + amount


@step(name="kept.begin", version=1, recovery=Recovery.RECOMPUTE)
def begin(value: float) -> list[float]:
    return [value]


@step(name="kept.append", version=1, recovery=Recovery.RECOMPUTE)
def append(values: list[float], amount: int) -> list[float]:
    values.append(float(amount))
    return values


@step(name="kept.add_without_end", version=1, recovery=Recovery.RECOMPUTE)
def add_without_end(value: float, amount: int) -> float:
    return math.inf if amount == 3 else value + amount
"""


@pytest.fixture
def steps(install_step_package: Callable[..., None]) -> types.ModuleType:
    install_step_package(
        "kept-steps", {"kept_steps.steps": _KEPT_STEPS}, {"kept": "kept_steps.steps"}
    )
    return importlib.import_module("kept_steps.steps")


def _build_list_loop(steps: types.ModuleType, amounts: list[int], body: LoopBody) -> Workflow:
    return (
        Workflow("kept")
        .add_variable("start", float)
        .add_step("amounts", steps.list_amounts, Var("start"), amounts=amounts)
        .add_for_each("count", start=Var("start"), items=Output("amounts"), body=body)
    )


def _build_counting_loop(steps: types.ModuleType, max_passes: int, on_limit: OnLimit) -> Workflow:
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
        .add_loop_until("count", body=body, max_passes=max_passes, on_limit=on_limit)
    )


def test_each_pass_and_its_loop_over_a_list_keep_their_output(steps: types.ModuleType) -> None:
    # Arrange
    body = LoopBody().add_step("add", steps.add, LoopInput(), LoopItem())
    workflow = _build_list_loop(steps, [5, 3, 7], body)

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    keys = ["count/1", "count/2", "count/3", "count"]
    assert [run.get_step_output(key) for key in keys] == [15.0, 18.0, 25.0, 25.0]


def test_a_pass_and_its_loop_keep_their_output_as_it_was_when_each_ended(
    steps: types.ModuleType,
) -> None:
    # Arrange
    body = LoopBody().add_step("append", steps.append, LoopInput(), LoopItem())
    workflow = (
        Workflow("kept")
        .add_variable("start", float)
        .add_step("amounts", steps.list_amounts, Var("start"), amounts=[5, 3])
        .add_step("first", steps.begin, Var("start"))
        .add_for_each("count", start=Output("first"), items=Output("amounts"), body=body)
        .add_step("after", steps.append, Output("count"), 9)
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0))

    # Assert
    assert run.get_step_output("count/1") == [1.0, 5.0]
    assert run.get_step_output("count/2") == [1.0, 5.0, 3.0]
    assert run.get_step_output("count") == [1.0, 5.0, 3.0]


def test_each_pass_of_a_loop_until_keeps_the_value_that_it_passes_on(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _build_counting_loop(steps, 10, OnLimit.STOP)

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0, goal=2.0))

    # Assert
    assert [run.get_step_output(f"count/{number}") for number in (1, 2, 3)] == [1.0, 2.0, 3.0]
    assert run.get_step_output("count") == 3.0


@pytest.mark.parametrize(
    ("goal", "expected"),
    [
        pytest.param(2.0, LoopResult(3.0, True), id="converged"),
        pytest.param(9.0, LoopResult(4.0, False), id="at-its-limit"),
    ],
)
def test_a_loop_that_goes_on_at_its_limit_keeps_its_loop_result(
    steps: types.ModuleType, goal: float, expected: LoopResult[float]
) -> None:
    # Arrange
    workflow = _build_counting_loop(steps, 4, OnLimit.CONTINUE)

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=0.0, goal=goal))

    # Assert
    assert run.get_step_output("count") == expected


def test_a_pass_whose_output_holds_no_finite_number_fails_with_its_loop(
    steps: types.ModuleType,
) -> None:
    # Arrange
    body = LoopBody().add_step("add", steps.add_without_end, LoopInput(), LoopItem())
    workflow = _build_list_loop(steps, [5, 3, 7], body)

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.FAILED
    rows = {record.step_key: record for record in run.list_step_statuses()}
    assert rows["count/2"].status is StepStatus.FAILED
    assert rows["count/2"].error_type == "UnsupportedValueError"
    assert rows["count"].status is StepStatus.FAILED
    assert "count/3" not in rows


@pytest.mark.parametrize(
    ("step_key", "reason"),
    [
        pytest.param("count/2", "the pass 'count/2' .*: a pass keeps one when it ends", id="pass"),
        pytest.param("count", "the step 'count' .*a loop keeps one when it ends", id="loop"),
    ],
)
def test_a_pass_and_a_loop_that_did_not_end_have_no_recorded_output(
    steps: types.ModuleType, step_key: str, reason: str
) -> None:
    body = LoopBody().add_step("add", steps.add_without_end, LoopInput(), LoopItem())
    run = get_finished_run(
        _build_list_loop(steps, [5, 3, 7], body).run(project=RUN_PROJECT, start=10.0)
    )

    with pytest.raises(StepOutputNotRecordedError, match=reason):
        run.get_step_output(step_key)
