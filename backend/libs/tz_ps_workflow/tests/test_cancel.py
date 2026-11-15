from __future__ import annotations

import importlib
import types
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from tz_ps_models import StepStatus, WorkflowRunStatus
from tz_ps_testing.workflow_runs import (
    RUN_PROJECT,
    RUN_SECONDS,
    get_finished_run,
    list_step_keys_and_statuses,
)
from tz_ps_workflow import LoopBody, LoopInput, Output, Var, Workflow, get_workflow_run

_HELD_STEPS = """\
import threading
from pathlib import Path

from tz_ps_workflow import Recovery, step

started = threading.Event()
released = threading.Event()


@step(name="held.hold", version=1)
def hold(value: float) -> float:
    started.set()
    released.wait(timeout=30.0)
    return value + 1.0


@step(name="held.add_one", version=1, recovery=Recovery.RECOMPUTE)
def add_one(value: float) -> float:
    return value + 1.0


@step(name="held.write", version=1)
def write(value: float, path: str) -> None:
    Path(path).write_text(repr(value), encoding="utf-8")
"""


@pytest.fixture
def held(install_step_package: Callable[..., None]) -> Iterator[types.ModuleType]:
    install_step_package(
        "held-steps", {"held_steps.steps": _HELD_STEPS}, {"held": "held_steps.steps"}
    )
    steps = importlib.import_module("held_steps.steps")
    yield steps
    steps.released.set()


def test_a_cancel_during_a_step_keeps_its_output_and_runs_no_later_step(
    held: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    written = tmp_path / "written.txt"
    workflow = (
        Workflow("held")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_step("hold", held.hold, Var("start"))
        .add_step("write", held.write, path=Var("path"))
    )
    run = workflow.run(project=RUN_PROJECT, start=1.0, path=str(written))
    assert held.started.wait(timeout=RUN_SECONDS)

    # Act
    get_workflow_run(run.run_id).cancel()
    waiting = str(run.get_status())
    held.released.set()
    get_finished_run(run)

    # Assert
    assert waiting == "running, cancel requested"
    assert run.get_status().status is WorkflowRunStatus.CANCELLED
    assert run.get_step_output("hold") == 2.0
    assert list_step_keys_and_statuses(run) == [("hold", StepStatus.SUCCEEDED)]
    assert not written.exists()


def test_a_cancel_during_the_last_step_ends_the_run_as_cancelled(held: types.ModuleType) -> None:
    # Arrange
    workflow = (
        Workflow("held").add_variable("start", float).add_step("hold", held.hold, Var("start"))
    )
    run = workflow.run(project=RUN_PROJECT, start=1.0)
    assert held.started.wait(timeout=RUN_SECONDS)

    # Act
    get_workflow_run(run.run_id).cancel()
    held.released.set()
    get_finished_run(run)

    # Assert
    assert run.get_status().status is WorkflowRunStatus.CANCELLED
    assert run.get_step_output("hold") == 2.0


@pytest.mark.parametrize(
    ("up_to", "loop_status", "pass_status"),
    [
        pytest.param("raise-loop/1/hold", StepStatus.CANCELLED, StepStatus.CANCELLED, id="step"),
        pytest.param("raise-loop/1", StepStatus.CANCELLED, StepStatus.SUCCEEDED, id="pass"),
        pytest.param("raise-loop", StepStatus.SUCCEEDED, StepStatus.SUCCEEDED, id="loop"),
    ],
)
def test_a_cancel_during_the_row_the_run_stops_after_ends_the_run_as_cancelled(
    held: types.ModuleType, up_to: str, loop_status: StepStatus, pass_status: StepStatus
) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("hold", held.hold, LoopInput())
        .set_finished_when(Output("hold") > 0.0, value=Output("hold"))
    )
    workflow = (
        Workflow("held")
        .add_variable("start", float)
        .add_step("add", held.add_one, Var("start"))
        .add_loop_until("raise-loop", max_passes=5, body=body)
        .add_step("after", held.add_one, Output("raise-loop"))
    )
    run = workflow.run(project=RUN_PROJECT, start=1.0, up_to=up_to)
    assert held.started.wait(timeout=RUN_SECONDS)

    # Act
    run.cancel()
    held.released.set()
    get_finished_run(run)

    # Assert
    assert str(run.get_status()) == "cancelled"
    assert list_step_keys_and_statuses(run) == [
        ("add", StepStatus.SUCCEEDED),
        ("raise-loop", loop_status),
        ("raise-loop/1", pass_status),
        ("raise-loop/1/hold", StepStatus.SUCCEEDED),
    ]


def test_a_cancel_in_a_pass_ends_the_loop_as_cancelled(held: types.ModuleType) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("hold", held.hold, LoopInput())
        .set_finished_when(Output("hold") > 10.0, value=Output("hold"))
        .add_step("raise", held.add_one, LoopInput())
    )
    workflow = (
        Workflow("held")
        .add_variable("start", float)
        .add_step("add", held.add_one, Var("start"))
        .add_loop_until("raise-loop", max_passes=5, body=body)
    )
    run = workflow.run(project=RUN_PROJECT, start=1.0)
    assert held.started.wait(timeout=RUN_SECONDS)

    # Act
    run.cancel()
    held.released.set()
    get_finished_run(run)

    # Assert
    assert run.get_status().status is WorkflowRunStatus.CANCELLED
    assert list_step_keys_and_statuses(run) == [
        ("add", StepStatus.SUCCEEDED),
        ("raise-loop", StepStatus.CANCELLED),
        ("raise-loop/1", StepStatus.CANCELLED),
        ("raise-loop/1/hold", StepStatus.SUCCEEDED),
    ]


def test_a_cancel_of_a_run_that_has_ended_leaves_it_as_it_ended(held: types.ModuleType) -> None:
    held.released.set()
    workflow = Workflow("held").add_variable("start", float)
    run = get_finished_run(
        workflow.add_step("hold", held.hold, Var("start")).run(project=RUN_PROJECT, start=1.0)
    )

    run.cancel()

    assert str(run.get_status()) == "succeeded"
