"""Which runs this process can take over, by their step packages, and the take-over of a run
that its process left queued (decision 34 of the design)."""

from __future__ import annotations

import importlib
import time
import types
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import pytest
from dbos import DBOS, SetWorkflowID
from tz_ps_durable_runner import runtime
from tz_ps_durable_runner.root_workflows import submit_root_workflow
from tz_ps_durable_runner.runtime import (
    build_run_queue_name,
    build_run_workflow_id,
    run_workflow_durably,
    submit_taken_over_run,
)
from tz_ps_models import (
    RequiredStep,
    StepRecord,
    StepStatus,
    WorkflowRunRequest,
    WorkflowRunStatus,
)
from tz_ps_testing.workflow_runs import NO_DELETIONS
from tz_ps_workflow import Var, Workflow
from tz_ps_workflow._durable_runs import WorkflowEngine
from tz_ps_workflow._generator import build_module_text
from tz_ps_workflow._stored_code import write_module_text

from tz_ps_conductor.dependencies import (
    get_object_store,
    get_persistence,
    get_runner,
    get_workflow_run_store,
)

_STEPS = """\
from tz_ps_workflow import step


@step(name="costs.add_cost", version={version})
def add_cost(value: float) -> float:
    return value + 1.0
"""

_BROKEN = 'raise RuntimeError("the cost table is missing")\n'

_PACKAGE = "cost-steps"

_STOPPED = "stopped-executor"

_RUN_SECONDS = 60.0

_A_LONG_TIME = 3600.0


def _install(install_step_package: Callable[..., None], source: str) -> types.ModuleType | None:
    install_step_package(_PACKAGE, {"cost_steps.steps": source}, {"costs": "cost_steps.steps"})
    try:
        return importlib.import_module("cost_steps.steps")
    except RuntimeError:
        return None


def _create_run_requiring(version: int, module: str = "cost_steps.steps") -> str:
    run_id = uuid4().hex
    required = RequiredStep(name="costs.add_cost", version=version, module=module, package=_PACKAGE)
    request = WorkflowRunRequest(code_hash="abc", values={}, steps=(required,))
    get_workflow_run_store().create(run_id, request, executor_id=_STOPPED)
    return run_id


@pytest.mark.parametrize("installed", [2, 3], ids=["the recorded version", "a newer version"])
def test_a_process_with_the_recorded_version_of_each_step_or_newer_can_run_the_run(
    install_step_package: Callable[..., None], installed: int
) -> None:
    _install(install_step_package, _STEPS.format(version=installed))
    run_id = _create_run_requiring(version=2)

    assert (
        WorkflowEngine(
            get_workflow_run_store(), get_object_store(), NO_DELETIONS
        ).find_missing_step_package(run_id)
        is None
    )


def test_a_process_with_an_older_version_of_a_step_has_its_package_missing(
    install_step_package: Callable[..., None],
) -> None:
    _install(install_step_package, _STEPS.format(version=1))
    run_id = _create_run_requiring(version=2)

    assert (
        WorkflowEngine(
            get_workflow_run_store(), get_object_store(), NO_DELETIONS
        ).find_missing_step_package(run_id)
        == _PACKAGE
    )


def test_a_process_whose_step_module_no_entry_point_announces_has_its_package_missing(
    install_step_package: Callable[..., None],
) -> None:
    _install(install_step_package, _STEPS.format(version=2))
    run_id = _create_run_requiring(version=2, module="other_steps.steps")

    assert (
        WorkflowEngine(
            get_workflow_run_store(), get_object_store(), NO_DELETIONS
        ).find_missing_step_package(run_id)
        == _PACKAGE
    )


def test_a_process_whose_step_module_fails_to_import_has_its_package_missing(
    install_step_package: Callable[..., None],
) -> None:
    _install(install_step_package, _BROKEN)
    run_id = _create_run_requiring(version=1)

    assert (
        WorkflowEngine(
            get_workflow_run_store(), get_object_store(), NO_DELETIONS
        ).find_missing_step_package(run_id)
        == _PACKAGE
    )


def _store_a_run_of_a_stopped_process(
    steps: types.ModuleType, tmp_path: Path, run_id: str | None = None, executor_id: str = _STOPPED
) -> str:
    workflow = Workflow("costs").add_variable("start", float)
    workflow.add_step("add", steps.add_cost, Var("start"))
    text = build_module_text(workflow._graph, "costs.py")
    required = RequiredStep(
        name="costs.add_cost", version=1, module="cost_steps.steps", package=_PACKAGE
    )
    request = WorkflowRunRequest(
        code_hash=write_module_text(get_object_store(), text),
        values={"start": 1.0},
        steps=(required,),
    )
    run_id = run_id or uuid4().hex
    get_workflow_run_store().create(run_id, request, executor_id=executor_id)
    return run_id


def _wait_for_the_end(run_id: str) -> WorkflowRunStatus:
    deadline = time.monotonic() + _RUN_SECONDS
    while time.monotonic() < deadline:
        status = get_workflow_run_store().get(run_id).status
        if status.is_terminal:
            return status
        time.sleep(0.05)
    raise AssertionError(f"workflow run {run_id!r} did not end")


@pytest.mark.parametrize("is_enqueued", [False, True], ids=["never enqueued", "never dequeued"])
def test_a_run_that_a_stopped_process_left_queued_is_taken_over_and_runs(
    install_step_package: Callable[..., None],
    quick_take_over: float,
    tmp_path: Path,
    is_enqueued: bool,
) -> None:
    # Arrange
    steps = _install(install_step_package, _STEPS.format(version=1))
    assert steps is not None
    run_id = _store_a_run_of_a_stopped_process(steps, tmp_path)
    get_runner()
    if is_enqueued:
        queue = build_run_queue_name(_STOPPED)
        submit_root_workflow(build_run_workflow_id(run_id), queue, run_workflow_durably, run_id)

    # Act
    status = _wait_for_the_end(run_id)

    # Assert
    assert status is WorkflowRunStatus.SUCCEEDED
    assert get_workflow_run_store().get(run_id).executor_id not in (None, _STOPPED)


def test_a_run_its_stopped_process_enqueues_after_the_take_over_reads_it_is_taken_over_and_runs(
    install_step_package: Callable[..., None],
    quick_take_over: float,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    steps = _install(install_step_package, _STEPS.format(version=1))
    assert steps is not None
    run_id = _store_a_run_of_a_stopped_process(steps, tmp_path)
    workflow_id = build_run_workflow_id(run_id)
    read_workflow_status = DBOS.get_workflow_status
    reads: list[str] = []

    def enqueue_after_the_first_read(read_id: str) -> object:
        status = read_workflow_status(read_id)
        if read_id == workflow_id and not reads:
            reads.append(read_id)
            queue = build_run_queue_name(_STOPPED)
            submit_root_workflow(workflow_id, queue, run_workflow_durably, run_id)
        return status

    monkeypatch.setattr(DBOS, "get_workflow_status", enqueue_after_the_first_read)

    # Act
    get_runner()
    status = _wait_for_the_end(run_id)

    # Assert
    assert reads == [workflow_id]
    assert status is WorkflowRunStatus.SUCCEEDED


def test_a_cancelled_run_that_is_taken_over_ends_the_step_its_stopped_process_left_running(
    install_step_package: Callable[..., None], quick_take_over: None, tmp_path: Path
) -> None:
    # Arrange
    steps = _install(install_step_package, _STEPS.format(version=1))
    assert steps is not None
    store = get_workflow_run_store()
    run_id = _store_a_run_of_a_stopped_process(steps, tmp_path)
    store.mark_running(run_id)
    running = StepRecord(step_key="add", status=StepStatus.RUNNING, started_at=datetime.now(UTC))
    store.record_steps(run_id, [running])
    # A beat from before the process stopped, and a cancel that treats any beat as live, so
    # the cancel marks the run and leaves the take-over loop to stop it.
    get_persistence().heartbeat_store.record_beat(_STOPPED, time.time() - _A_LONG_TIME)
    store.record_cancel(run_id, since=0.0)

    # Act
    get_runner()
    status = _wait_for_the_end(run_id)

    # Assert
    assert status is WorkflowRunStatus.CANCELLED
    assert [(step.step_key, step.status) for step in store.list_steps(run_id)] == [
        ("add", StepStatus.CANCELLED)
    ]
    assert store.list_steps(run_id)[0].finished_at is not None


@pytest.mark.parametrize("is_started", [False, True], ids=["queued", "running"])
def test_a_run_whose_hand_off_fails_once_is_taken_over_again_and_runs(
    install_step_package: Callable[..., None],
    quick_take_over: float,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    is_started: bool,
) -> None:
    # Arrange
    steps = _install(install_step_package, _STEPS.format(version=1))
    assert steps is not None
    hand_offs: list[str] = []

    def fail_the_first_hand_off(run_id: str) -> bool:
        hand_offs.append(run_id)
        if len(hand_offs) == 1:
            raise RuntimeError("database is locked")
        return submit_taken_over_run(run_id)

    monkeypatch.setattr(runtime, "submit_taken_over_run", fail_the_first_hand_off)
    run_id = _store_a_run_of_a_stopped_process(steps, tmp_path)
    if is_started:
        get_workflow_run_store().mark_running(run_id)
    get_runner()

    # Act
    status = _wait_for_the_end(run_id)

    # Assert
    assert status is WorkflowRunStatus.SUCCEEDED
    assert hand_offs[:2] == [run_id, run_id]


def test_a_run_this_process_launches_is_left_to_its_launch(
    install_step_package: Callable[..., None], quick_take_over: float, tmp_path: Path
) -> None:
    # Arrange
    steps = _install(install_step_package, _STEPS.format(version=1))
    assert steps is not None
    get_runner()

    # Act
    run_id = _store_a_run_of_a_stopped_process(steps, tmp_path, executor_id=DBOS.executor_id)
    time.sleep(quick_take_over * 2)

    # Assert
    assert get_workflow_run_store().get(run_id).status is WorkflowRunStatus.QUEUED
    assert DBOS.get_workflow_status(build_run_workflow_id(run_id)) is None


@DBOS.workflow()
def _end_at_once(run_id: str) -> None:
    """Stands in for a run's durable workflow that ended before the run recorded its end."""


def test_a_run_whose_durable_workflow_ended_without_its_end_fails_at_its_take_over(
    install_step_package: Callable[..., None], quick_take_over: float, tmp_path: Path
) -> None:
    # Arrange
    steps = _install(install_step_package, _STEPS.format(version=1))
    assert steps is not None
    get_runner()
    run_id = uuid4().hex
    with SetWorkflowID(build_run_workflow_id(run_id)):
        DBOS.start_workflow(_end_at_once, run_id).get_result()
    _store_a_run_of_a_stopped_process(steps, tmp_path, run_id)

    # Act
    status = _wait_for_the_end(run_id)

    # Assert
    assert status is WorkflowRunStatus.FAILED
    note = get_workflow_run_store().get(run_id).note
    assert note == "its durable workflow ended before the run recorded its end"
