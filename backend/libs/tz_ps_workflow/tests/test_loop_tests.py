from __future__ import annotations

import importlib
import types
from collections.abc import Callable

import pytest
from tz_ps_models import StepStatus, WorkflowRunStatus
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run, list_step_keys_and_statuses
from tz_ps_workflow import (
    All,
    Any,
    Branch,
    Equal,
    LoopBody,
    LoopInput,
    Not,
    NotEqual,
    Output,
    PassNumber,
    Previous,
    Var,
    Workflow,
    WorkflowRun,
)

_LEVEL_STEPS = """\
import numpy as np
from pydantic import BaseModel, ConfigDict

from tz_ps_workflow import Recovery, step


class Reading(BaseModel):
    model_config = ConfigDict(frozen=True)

    level: float
    label: str


@step(name="levels.count", version=1, recovery=Recovery.RECOMPUTE)
def count(passed: int) -> int:
    return passed + 1


@step(name="levels.keep", version=1, recovery=Recovery.RECOMPUTE)
def keep(passed: int) -> int:
    return passed


@step(name="levels.pick", version=1)
def pick(passed: int, levels: list[float]) -> float:
    return levels[passed - 1]


@step(name="levels.read", version=1)
def read(level: float) -> Reading:
    return Reading(level=level, label=f"level {level}")


@step(name="levels.divide", version=1, recovery=Recovery.RECOMPUTE)
def divide(level: float, by: float) -> float:
    return level / by


@step(name="levels.zero-level", version=1)
def zero_level(passed: int) -> float:
    return np.float64(passed) * 0.0


@step(name="levels.zero-count", version=1, recovery=Recovery.RECOMPUTE)
def zero_count(passed: int) -> int:
    return np.int64(passed) * 0
"""

_LEVEL = Output("level")
_CHANGE = abs(_LEVEL - Previous(_LEVEL)) / Previous(_LEVEL)


@pytest.fixture
def levels(install_step_package: Callable[..., None]) -> types.ModuleType:
    install_step_package(
        "level-steps", {"level_steps.steps": _LEVEL_STEPS}, {"levels": "level_steps.steps"}
    )
    return importlib.import_module("level_steps.steps")


def _build_levels_workflow(steps: types.ModuleType, test: object, levels: list[float]) -> Workflow:
    """Each pass counts itself, and picks the level of its number from ``levels``."""
    body = (
        LoopBody()
        .add_step("count", steps.count, LoopInput())
        .add_step("level", steps.pick, Output("count"), levels=levels)
        .add_step("reading", steps.read, Output("level"))
        .set_finished_when(test, value=Output("count"))  # type: ignore[arg-type]
        .add_step("passed", steps.keep, Output("count"))
    )
    return (
        Workflow("levels")
        .add_variable("start", int, default=0)
        .add_variable("limit", float, default=0.05)
        .add_variable("passes", int, default=3)
        .add_step("first", steps.keep, Var("start"))
        .add_loop_until("level-loop", body=body, max_passes=len(levels))
    )


def _list_loop_rows(run: WorkflowRun) -> list[tuple[str, StepStatus]]:
    rows = list_step_keys_and_statuses(run)
    return [(key, status) for key, status in rows if key.endswith(("/level", "level-loop"))]


def _build_rows(passes: int) -> list[tuple[str, StepStatus]]:
    """The rows of a loop that succeeded after ``passes`` passes."""
    picks = [
        (f"level-loop/{number}/level", StepStatus.SUCCEEDED) for number in range(1, passes + 1)
    ]
    return [("level-loop", StepStatus.SUCCEEDED), *picks]


@pytest.mark.parametrize(
    "test",
    [
        Previous(_LEVEL) < 1000.0,
        NotEqual(Previous(_LEVEL), -1.0),
        Not(Previous(_LEVEL) > 1000.0),
        All(_LEVEL > 0.0, Previous(_LEVEL) < 1000.0),
        Any(_LEVEL < 0.0, Previous(_LEVEL) < 1000.0),
        Not(All(_LEVEL > 0.0, Previous(_LEVEL) > 1000.0)),
        Not(Any(_LEVEL < 0.0, Previous(_LEVEL) > 1000.0)),
        Not(Any(Previous(_LEVEL) > 1000.0, _LEVEL < 0.0)),
        Not(Equal(Previous(_LEVEL), -1.0)),
        Previous(Output("reading").level) < Output("reading").level,
    ],
    ids=[
        "order",
        "not-equal",
        "not",
        "all",
        "any",
        "not-all",
        "not-any",
        "not-any-that-reads-the-pass-before-first",
        "not-of-equal",
        "field",
    ],
)
def test_a_test_that_reads_the_pass_before_does_not_hold_in_pass_1(
    levels: types.ModuleType, test: object
) -> None:
    workflow = _build_levels_workflow(levels, test, [10.0, 12.0, 12.5])

    run = get_finished_run(workflow.run(project=RUN_PROJECT))

    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert _list_loop_rows(run) == _build_rows(2)


def test_any_holds_in_pass_1_when_a_condition_that_reads_this_pass_holds(
    levels: types.ModuleType,
) -> None:
    workflow = _build_levels_workflow(
        levels, Any(_LEVEL > 0.0, Previous(_LEVEL) > 1000.0), [10.0, 12.0]
    )

    run = get_finished_run(workflow.run(project=RUN_PROJECT))

    assert _list_loop_rows(run) == _build_rows(1)


@pytest.mark.parametrize(
    "test",
    [
        Not(All(_LEVEL < 0.0, Previous(_LEVEL) > 1000.0)),
        Not(All(Previous(_LEVEL) > 1000.0, _LEVEL < 0.0)),
    ],
    ids=["this-pass-first", "the-pass-before-first"],
)
def test_not_all_holds_in_pass_1_when_a_condition_that_reads_this_pass_is_false(
    levels: types.ModuleType, test: object
) -> None:
    workflow = _build_levels_workflow(levels, test, [10.0, 12.0])

    run = get_finished_run(workflow.run(project=RUN_PROJECT))

    assert _list_loop_rows(run) == _build_rows(1)


@pytest.mark.parametrize(
    ("limit", "passes"), [(0.05, 3), (0.5, 2), (0.0, None)], ids=["pass-3", "pass-2", "never"]
)
def test_a_test_of_the_relative_change_holds_in_the_first_pass_whose_change_is_below_the_limit(
    levels: types.ModuleType, limit: float, passes: int | None
) -> None:
    workflow = _build_levels_workflow(levels, Var("limit") > _CHANGE, [10.0, 12.0, 12.5, 12.6])

    run = get_finished_run(workflow.run(project=RUN_PROJECT, limit=limit))

    rows = _list_loop_rows(run)
    if passes is None:
        assert run.get_status().status is WorkflowRunStatus.NOT_CONVERGED
        assert rows[0] == ("level-loop", StepStatus.NOT_CONVERGED)
        assert len(rows) == 5
    else:
        assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
        assert rows == _build_rows(passes)


@pytest.mark.parametrize("passes", [1, 2, 4])
def test_a_test_that_reads_the_pass_number_ends_the_loop_after_that_many_passes(
    levels: types.ModuleType, passes: int
) -> None:
    workflow = _build_levels_workflow(
        levels, PassNumber() >= Var("passes"), [1.0, 2.0, 3.0, 4.0, 5.0]
    )

    run = get_finished_run(workflow.run(project=RUN_PROJECT, passes=passes))

    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert _list_loop_rows(run) == _build_rows(passes)
    assert run.get_step_output(f"level-loop/{passes}/level") == float(passes)


@pytest.mark.parametrize(
    "test",
    [Var("limit") > _CHANGE, All(PassNumber() > 0, Var("limit") > _CHANGE)],
    ids=["comparison", "inside-a-join"],
)
def test_a_division_by_zero_in_a_loop_test_fails_the_run_and_its_loop_naming_the_test(
    levels: types.ModuleType, test: object
) -> None:
    workflow = _build_levels_workflow(levels, test, [0.0, 1.0, 2.0])

    run = get_finished_run(workflow.run(project=RUN_PROJECT))

    message = "the loop test of 'level-loop' divides by zero in the pass 'level-loop/2'"
    assert str(run.get_status()) == f"failed, {message}"
    loop = next(record for record in run.list_step_statuses() if record.step_key == "level-loop")
    assert (loop.status, loop.error_type, loop.error_message) == (
        StepStatus.FAILED,
        "ConditionDivisionByZeroError",
        message,
    )


@pytest.mark.parametrize(
    "test",
    [
        All(NotEqual(Previous(_LEVEL), 0.0), Var("limit") > _CHANGE),
        Not(Any(Equal(Previous(_LEVEL), 0.0), Var("limit") <= _CHANGE)),
    ],
    ids=["all", "not-any"],
)
def test_a_guard_before_a_division_by_the_pass_before_keeps_the_division_from_running(
    levels: types.ModuleType, test: object
) -> None:
    workflow = _build_levels_workflow(levels, test, [0.0, 50.0, 50.0])

    run = get_finished_run(workflow.run(project=RUN_PROJECT))

    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert _list_loop_rows(run) == _build_rows(3)


def test_a_division_by_zero_in_a_condition_fails_the_run_naming_the_condition(
    levels: types.ModuleType,
) -> None:
    workflow = (
        Workflow("levels")
        .add_variable("start", int, default=0)
        .add_variable("zero", int, default=0)
        .add_step("first", levels.count, Var("start"))
        .add_condition(
            "if-high",
            Output("first") / Var("zero") > 1.0,
            then=Branch().add_step("higher", levels.count, Output("first")),
            otherwise=Branch(),
        )
    )

    run = get_finished_run(workflow.run(project=RUN_PROJECT))

    assert str(run.get_status()) == "failed, the condition 'if-high' divides by zero"
    assert list_step_keys_and_statuses(run) == [("first", StepStatus.SUCCEEDED)]


@pytest.mark.parametrize("step_name", ["zero_level", "zero_count"])
def test_a_division_by_a_numpy_zero_that_a_step_gives_fails_the_run_naming_the_condition(
    levels: types.ModuleType, step_name: str
) -> None:
    workflow = (
        Workflow("levels")
        .add_variable("start", int, default=1)
        .add_step("first", getattr(levels, step_name), Var("start"))
        .add_condition(
            "if-high",
            Var("start") / Output("first") > 1.0,
            then=Branch().add_step("higher", levels.count, Var("start")),
            otherwise=Branch().add_step("lower", levels.keep, Var("start")),
        )
    )

    run = get_finished_run(workflow.run(project=RUN_PROJECT))

    assert str(run.get_status()) == "failed, the condition 'if-high' divides by zero"
    assert list_step_keys_and_statuses(run) == [("first", StepStatus.SUCCEEDED)]


def test_a_division_by_zero_in_a_step_fails_its_step_and_names_no_test(
    levels: types.ModuleType,
) -> None:
    workflow = (
        Workflow("levels")
        .add_variable("start", float, default=1.0)
        .add_step("first", levels.divide, Var("start"), by=0.0)
    )

    run = get_finished_run(workflow.run(project=RUN_PROJECT))

    assert str(run.get_status()) == "failed"
    (record,) = run.list_step_statuses()
    assert (record.step_key, record.error_type) == ("first", "ZeroDivisionError")
