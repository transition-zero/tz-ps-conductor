from __future__ import annotations

import importlib
import types
from collections.abc import Callable

import pytest
from tz_ps_models import NetworkRef, ObjectKey, StepStatus, VersionId, WorkflowRunStatus
from tz_ps_testing.workflow_runs import get_finished_run
from tz_ps_workflow import (
    LoopBody,
    LoopInput,
    Output,
    StepOutputNotRecordedError,
    Var,
    Workflow,
    WorkflowRun,
)

from tz_ps_composer.dependencies import get_object_store

_KEPT_STEPS = """\
from enum import Enum

from pydantic import BaseModel, ConfigDict
from tz_ps_models import NetworkRef
from tz_ps_workflow import Recovery, step


class Colour(Enum):
    RED = "red"
    BLUE = "blue"


class Summary(BaseModel):
    model_config = ConfigDict(frozen=True)

    count: int
    labels: tuple[str, ...]
    colour: Colour
    base: NetworkRef
    note: str | None


@step(name="kept.summarise", version=1)
def summarise(value: float) -> Summary:
    return Summary(
        count=int(value),
        labels=("gas", "wind"),
        colour=Colour.BLUE,
        base=NetworkRef(project="Demo", name="short-of-supply", version_id="v1"),
        note=None,
    )


@step(name="kept.pair", version=1)
def pair(value: float) -> tuple[float, str]:
    return (value, "kept")


@step(name="kept.add_two", version=1)
def add_two(value: float) -> float:
    return value + 2.0


@step(name="kept.add_one", version=1, recovery=Recovery.RECOMPUTE)
def add_one(value: float) -> float:
    return value + 1.0


class Estimate(BaseModel):
    model_config = ConfigDict(frozen=True)

    cost: float | None


@step(name="kept.no_cost", version=1)
def no_cost(value: float) -> float:
    return float("inf")


@step(name="kept.estimate", version=1)
def estimate(value: float) -> Estimate:
    return Estimate(cost=float("nan"))


class Level(Enum):
    KNOWN = 1.0
    UNKNOWN = float("nan")


@step(name="kept.level", version=1)
def level(value: float) -> Level:
    return Level.UNKNOWN


@step(name="kept.fail", version=1)
def fail(value: float) -> float:
    raise RuntimeError("the cost table is missing")
"""


@pytest.fixture
def kept(install_step_package: Callable[..., None]) -> types.ModuleType:
    install_step_package(
        "kept-steps", {"kept_steps.steps": _KEPT_STEPS}, {"kept": "kept_steps.steps"}
    )
    return importlib.import_module("kept_steps.steps")


def _run_steps(*steps: tuple[str, Callable[..., object]]) -> WorkflowRun:
    workflow = Workflow("kept").add_variable("start", float)
    for step_id, function in steps:
        workflow.add_step(step_id, function, Var("start"))
    return get_finished_run(workflow.run(start=3.0))


def test_a_recorded_model_reads_back_as_the_step_returned_it(kept: types.ModuleType) -> None:
    run = _run_steps(("summarise", kept.summarise))

    output = run.get_step_output("summarise")

    assert output == kept.Summary(
        count=3,
        labels=("gas", "wind"),
        colour=kept.Colour.BLUE,
        base=NetworkRef(project="Demo", name="short-of-supply", version_id=VersionId("v1")),
        note=None,
    )


def test_a_recorded_tuple_reads_back_as_a_tuple(kept: types.ModuleType) -> None:
    run = _run_steps(("pair", kept.pair))

    assert run.get_step_output("pair") == (3.0, "kept")


def test_a_recorded_output_is_kept_under_the_run_and_its_step_key(
    kept: types.ModuleType,
) -> None:
    run = _run_steps(("pair", kept.pair))

    key = ObjectKey(f"workflow-run/{run.run_id}/pair/recorded/output.json")
    assert get_object_store().exists(key)


def test_the_output_of_a_step_in_a_pass_is_read_by_its_step_key(kept: types.ModuleType) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("add", kept.add_two, LoopInput())
        .set_finished_when(Output("add") > 100.0, value=Output("add"))
    )
    workflow = (
        Workflow("kept")
        .add_variable("start", float)
        .add_step("first", kept.add_one, Var("start"))
        .add_loop_until("count", body=body, max_passes=3)
    )

    # Act
    run = get_finished_run(workflow.run(start=1.0))

    # Assert
    assert [run.get_step_output(f"count/{number}/add") for number in (1, 2, 3)] == [4.0, 6.0, 8.0]


@pytest.mark.parametrize(
    "step_key", ["add", "fail", "nothing"], ids=["recomputed", "failed", "unknown"]
)
def test_a_step_that_kept_no_output_has_no_recorded_output(
    kept: types.ModuleType, step_key: str
) -> None:
    run = _run_steps(("add", kept.add_one), ("fail", kept.fail))

    with pytest.raises(StepOutputNotRecordedError, match=repr(step_key)):
        run.get_step_output(step_key)


@pytest.mark.parametrize(
    "step_name", ["no_cost", "estimate", "level"], ids=["float", "model-field", "enum-member"]
)
def test_a_recorded_step_that_answers_a_number_that_is_not_finite_fails(
    kept: types.ModuleType, step_name: str
) -> None:
    run = _run_steps(("answer", getattr(kept, step_name)))

    (record,) = run.list_step_statuses()
    assert run.get_status().status is WorkflowRunStatus.FAILED
    assert (record.status, record.error_type) == (StepStatus.FAILED, "UnsupportedValueError")
