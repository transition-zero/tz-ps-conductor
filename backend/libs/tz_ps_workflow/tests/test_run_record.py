from __future__ import annotations

import hashlib
import importlib
import time
import types
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from tz_ps_models import RecordResult, StepRecord, StepStatus, WorkflowRunStatus
from tz_ps_testing.workflow_runs import RUN_PROJECT, RUN_SECONDS, get_finished_run
from tz_ps_workflow import LoopBody, LoopInput, Output, Var, Workflow, WorkflowRun

from tz_ps_conductor.dependencies import get_workflow_run_store

_FOLLOWED_STEPS = """\
import threading

from tz_ps_workflow import Recovery, step

started = threading.Event()
released = threading.Event()
solved: list[float] = []


@step(name="followed.add_one", version=1, recovery=Recovery.RECOMPUTE)
def add_one(value: float) -> float:
    return value + 1.0


@step(name="followed.keep", version=1)
def keep(value: float) -> float:
    return value


@step(name="followed.solve", version=1)
def solve(value: float, wait_at: int) -> float:
    solved.append(value)
    if len(solved) == wait_at:
        started.set()
        released.wait(timeout=30.0)
    return value + 1.0


@step(name="followed.fail_with_nul", version=1)
def fail_with_nul(value: float) -> float:
    raise ValueError("bad byte \\x00 in file")


@step(name="followed.wait_to_record", version=1)
def wait_to_record(value: float) -> float:
    started.set()
    released.wait(timeout=30.0)
    return value


@step(name="followed.wait_to_recompute", version=1, recovery=Recovery.RECOMPUTE)
def wait_to_recompute(value: float) -> float:
    started.set()
    released.wait(timeout=30.0)
    return value
"""


@pytest.fixture
def followed(install_step_package: Callable[..., None]) -> types.ModuleType:
    install_step_package(
        "followed-steps",
        {"followed_steps.steps": _FOLLOWED_STEPS},
        {"followed": "followed_steps.steps"},
    )
    return importlib.import_module("followed_steps.steps")


def _list_stored_steps(run: WorkflowRun) -> list[tuple[str, StepStatus]]:
    return [
        (step.step_key, step.status) for step in get_workflow_run_store().list_steps(run.run_id)
    ]


@pytest.fixture
def release(followed: types.ModuleType) -> Iterator[None]:
    """Releases a waiting step however the test ends, so its run does not outlive it."""
    yield
    followed.released.set()


def _wait_until_started(followed: types.ModuleType) -> None:
    assert followed.started.wait(timeout=RUN_SECONDS)


def test_the_run_record_keeps_the_values_of_the_variables_and_the_code_hash(
    followed: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    written = tmp_path / "followed.py"
    workflow = (
        Workflow("followed")
        .add_variable("start", float)
        .add_variable("label", str, default="base")
        .add_step("add", followed.add_one, Var("start"))
        .write(written)
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.5))

    # Assert
    record = get_workflow_run_store().get(run.run_id)
    assert record.request.values == {"start": 1.5, "label": "base"}
    assert record.request.code_hash == hashlib.sha256(written.read_bytes()).hexdigest()
    assert record.status is WorkflowRunStatus.SUCCEEDED
    assert record.started_at is not None and record.finished_at is not None


def test_the_run_record_names_the_project_and_the_workflow(followed: types.ModuleType) -> None:
    # Arrange
    workflow = Workflow("raise-gas").add_variable("start", float)
    workflow.add_step("add", followed.add_one, Var("start"))

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0))

    # Assert
    request = get_workflow_run_store().get(run.run_id).request
    assert (request.project, request.workflow_name) == (RUN_PROJECT, "raise-gas")


def test_a_run_is_in_the_store_as_queued_or_running_when_run_answers(
    followed: types.ModuleType, release: None
) -> None:
    workflow = Workflow("followed").add_variable("start", float)
    workflow.add_step("wait", followed.wait_to_record, Var("start"))

    run = workflow.run(project=RUN_PROJECT, start=1.0)

    assert get_workflow_run_store().get(run.run_id).status in {
        WorkflowRunStatus.QUEUED,
        WorkflowRunStatus.RUNNING,
    }


def test_the_store_holds_a_recorded_step_as_running_while_it_runs(
    followed: types.ModuleType, release: None
) -> None:
    # Arrange
    workflow = (
        Workflow("followed")
        .add_variable("start", float)
        .add_step("add", followed.add_one, Var("start"))
        .add_step("wait", followed.wait_to_record)
    )

    # Act
    run = workflow.run(project=RUN_PROJECT, start=1.0)

    # Assert
    _wait_until_started(followed)
    assert _list_stored_steps(run) == [("add", StepStatus.SUCCEEDED), ("wait", StepStatus.RUNNING)]
    assert run.get_status().status is WorkflowRunStatus.RUNNING


def test_a_recomputed_step_waits_in_the_batch_until_a_recorded_step_starts_or_ends(
    followed: types.ModuleType, release: None
) -> None:
    # Arrange
    workflow = (
        Workflow("followed")
        .add_variable("start", float)
        .add_step("keep", followed.keep, Var("start"))
        .add_step("add", followed.add_one)
        .add_step("wait", followed.wait_to_recompute)
    )

    # Act
    run = workflow.run(project=RUN_PROJECT, start=1.0)

    # Assert
    _wait_until_started(followed)
    assert _list_stored_steps(run) == [("keep", StepStatus.SUCCEEDED)]


def test_the_run_end_writes_the_steps_that_wait_in_the_batch(
    followed: types.ModuleType,
) -> None:
    workflow = (
        Workflow("followed")
        .add_variable("start", float)
        .add_step("keep", followed.keep, Var("start"))
        .add_step("add", followed.add_one)
    )

    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0))

    assert _list_stored_steps(run) == [
        ("keep", StepStatus.SUCCEEDED),
        ("add", StepStatus.SUCCEEDED),
    ]


def test_the_statuses_show_the_solve_of_pass_3_as_running_while_it_runs(
    followed: types.ModuleType, release: None
) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("solve", followed.solve, LoopInput(), wait_at=3)
        .set_finished_when(Output("solve") > 10.0, value=Output("solve"))
        .add_step("raise", followed.add_one, LoopInput())
    )
    workflow = (
        Workflow("followed")
        .add_variable("start", float)
        .add_step("add", followed.add_one, Var("start"))
        .add_loop_until("raise-loop", max_passes=5, body=body)
    )

    # Act
    run = workflow.run(project=RUN_PROJECT, start=1.0)

    # Assert
    _wait_until_started(followed)
    statuses = [(step.step_key, step.status) for step in run.list_step_statuses()]
    assert statuses == [
        ("add", StepStatus.SUCCEEDED),
        ("raise-loop", StepStatus.RUNNING),
        ("raise-loop/1", StepStatus.SUCCEEDED),
        ("raise-loop/1/solve", StepStatus.SUCCEEDED),
        ("raise-loop/1/raise", StepStatus.SUCCEEDED),
        ("raise-loop/2", StepStatus.SUCCEEDED),
        ("raise-loop/2/solve", StepStatus.SUCCEEDED),
        ("raise-loop/2/raise", StepStatus.SUCCEEDED),
        ("raise-loop/3", StepStatus.RUNNING),
        ("raise-loop/3/solve", StepStatus.RUNNING),
    ]


def test_a_failed_step_whose_message_holds_the_nul_character_is_listed(
    followed: types.ModuleType,
) -> None:
    # Arrange
    workflow = Workflow("followed").add_variable("start", float)
    workflow.add_step("fail", followed.fail_with_nul, Var("start"))

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0))

    # Assert
    assert [(step.step_key, step.status) for step in run.list_step_statuses()] == [
        ("fail", StepStatus.FAILED)
    ]


def test_the_store_gets_the_message_of_a_failed_step_with_each_nul_character_replaced(
    followed: types.ModuleType, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    store = get_workflow_run_store()
    record_steps = store.record_steps
    written: list[StepRecord] = []

    def capture_steps(run_id: str, steps: list[StepRecord]) -> RecordResult:
        written.extend(steps)
        return record_steps(run_id, steps)

    monkeypatch.setattr(store, "record_steps", capture_steps)
    workflow = Workflow("followed").add_variable("start", float)
    workflow.add_step("fail", followed.fail_with_nul, Var("start"))

    # Act
    get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0))

    # Assert
    assert [step.error_message for step in written if step.status is StepStatus.FAILED] == [
        "bad byte \ufffd in file"
    ]


def test_the_end_of_the_run_is_recorded_when_the_last_batch_cannot_be_written(
    followed: types.ModuleType, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    store = get_workflow_run_store()

    def refuse_steps(run_id: str, steps: object) -> None:
        raise RuntimeError("database is locked")

    monkeypatch.setattr(store, "record_steps", refuse_steps)
    workflow = Workflow("followed").add_variable("start", float)
    workflow.add_step("add", followed.add_one, Var("start"))

    # Act
    run = workflow.run(project=RUN_PROJECT, start=1.0)

    # Assert
    with pytest.raises(RuntimeError, match="database is locked"):
        get_finished_run(run)
    assert store.get(run.run_id).status is WorkflowRunStatus.SUCCEEDED


def test_an_await_that_starts_after_the_end_still_raises_the_store_s_error(
    followed: types.ModuleType, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    store = get_workflow_run_store()

    def refuse_steps(run_id: str, steps: object) -> None:
        raise RuntimeError("database is locked")

    monkeypatch.setattr(store, "record_steps", refuse_steps)
    workflow = Workflow("followed").add_variable("start", float)
    workflow.add_step("add", followed.add_one, Var("start"))
    run = workflow.run(project=RUN_PROJECT, start=1.0)
    deadline = time.monotonic() + RUN_SECONDS
    while not store.get(run.run_id).status.is_terminal:
        assert time.monotonic() < deadline, "the run did not end"
        time.sleep(0.01)

    # Act and assert
    with pytest.raises(RuntimeError, match="database is locked"):
        get_finished_run(run)
