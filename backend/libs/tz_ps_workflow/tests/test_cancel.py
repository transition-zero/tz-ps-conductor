from __future__ import annotations

import importlib
import types
from collections.abc import Callable, Iterator, Sequence
from pathlib import Path

import pytest
from tz_ps_models import (
    RecordResult,
    RequiredStep,
    StepRecord,
    StepStatus,
    WorkflowRunRequest,
    WorkflowRunStatus,
)
from tz_ps_testing.workflow_runs import (
    RUN_PROJECT,
    RUN_SECONDS,
    get_finished_run,
    list_step_keys_and_statuses,
)
from tz_ps_workflow import LoopBody, LoopInput, Output, Var, Workflow, get_workflow_run

from tz_ps_conductor.dependencies import get_workflow_run_store

_CODE_HASH = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"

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


_STOPPING_STEPS = """\
from tz_ps_workflow import Recovery, step
from tz_ps_workflow._engine import RunCancelledError


@step(name="stopping.stop", version=1)
def stop(value: float) -> float:
    raise RunCancelledError("the run was cancelled while the step was working")


@step(name="stopping.add_one", version=1, recovery=Recovery.RECOMPUTE)
def add_one(value: float) -> float:
    return value + 1.0
"""


@pytest.fixture
def stopping(install_step_package: Callable[..., None]) -> types.ModuleType:
    install_step_package(
        "stopping-steps",
        {"stopping_steps.steps": _STOPPING_STEPS},
        {"stopping": "stopping_steps.steps"},
    )
    return importlib.import_module("stopping_steps.steps")


def test_a_step_that_stops_itself_for_a_cancel_reads_cancelled_and_so_does_the_run(
    stopping: types.ModuleType,
) -> None:
    """The solve step stops its network run and raises."""
    # Arrange
    workflow = (
        Workflow("stopping")
        .add_variable("start", float)
        .add_step("stop", stopping.stop, Var("start"))
        .add_step("later", stopping.add_one, Var("start"))
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.CANCELLED
    assert list_step_keys_and_statuses(run) == [("stop", StepStatus.CANCELLED)]


def test_a_cancel_of_a_run_that_no_live_process_holds_ends_it_at_once() -> None:
    """A run waiting for a process with its step package reads no cancel, so the cancel ends
    it; otherwise the guard of one live run would hold its workflow for good."""
    # Arrange
    store = get_workflow_run_store()
    # A step no package here announces, so no live process takes the run over.
    missing = RequiredStep(name="costs.set", version=1, module="costs.steps", package="costs")
    request = WorkflowRunRequest(
        project=RUN_PROJECT,
        workflow_name="waiting",
        workflow_version_id="v1",
        code_hash=_CODE_HASH,
        values={},
        steps=(missing,),
    )
    store.create("waiting", request, executor_id="a process that stopped")

    # Act
    get_workflow_run("waiting").cancel()

    # Assert
    assert store.get("waiting").status is WorkflowRunStatus.CANCELLED


def test_a_step_does_not_run_when_the_store_holds_its_run_as_ended(
    held: types.ModuleType, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A cancel that lands after the engine read the store ends a run this process still
    runs, and the step's own write is where the engine learns it. Without that answer the
    step would run and write a network version of its own, beside the process that holds
    the run now."""
    # Arrange
    held.released.set()
    written = tmp_path / "written.txt"
    store = get_workflow_run_store()
    record_steps = store.record_steps

    def refuse_the_write_step(run_id: str, steps: Sequence[StepRecord]) -> RecordResult:
        if any(step.step_key == "write" for step in steps):
            return RecordResult.CONFLICT
        return record_steps(run_id, steps)

    monkeypatch.setattr(store, "record_steps", refuse_the_write_step)
    workflow = (
        Workflow("held")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_step("hold", held.hold, Var("start"))
        .add_step("write", held.write, path=Var("path"))
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0, path=str(written)))

    # Assert
    assert not written.exists()
    assert run.get_status().status is WorkflowRunStatus.CANCELLED
    assert list_step_keys_and_statuses(run) == [("hold", StepStatus.SUCCEEDED)]
