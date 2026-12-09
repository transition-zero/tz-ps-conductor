"""A replay of a durable workflow is made with ``DBOS.fork_workflow`` from after its last
step, so each step that ran before answers from its record."""

from __future__ import annotations

import asyncio
import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import datetime
from typing import Any

import pytest
from dbos import DBOS, SetWorkflowID, WorkflowHandle, WorkflowStatusString
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_durable_runner import (
    DbosExecutor,
    DbosStepRecorder,
    DbosWorkflowRunExecutor,
    DurableConfig,
    DurableRuntime,
    start_durable_runtime,
    stop_durable_runtime,
)
from tz_ps_durable_runner.errors import WorkflowRunsNotBoundError
from tz_ps_durable_runner.runtime import build_run_workflow_id
from tz_ps_models import NewVersionTarget, RunRetention, StoredVersionInput
from tz_ps_ports import StepNotRecordedError, StepRecorder

_TIMEOUT_SECONDS = 30.0

# A module-level workflow reads these, because a fork replays the inputs that the first
# run recorded.
_calls: list[str] = []
_step_keys = ["first", "second"]


@DBOS.workflow()
def _record_two_steps() -> list[str]:
    recorder = DbosStepRecorder()
    first = recorder.run_step(_step_keys[0], _call, "first")
    second = recorder.run_step(_step_keys[1], _call, "second")
    return [first, second]


@DBOS.workflow()
def _record_an_async_step() -> str:
    with asyncio.Runner() as runner:
        answered = runner.run(DbosStepRecorder().run_async_step("async", _call_later, "async"))
        # The async step made DBOS's pool the loop's default, which the close would shut down.
        runner.get_loop().set_default_executor(ThreadPoolExecutor())
    return answered


async def _call_later(name: str) -> str:
    return _call(name)


def _call(name: str) -> str:
    _calls.append(name)
    return f"{name} answered"


class _RecordingWorkflowRuns:
    def __init__(self) -> None:
        self.recorders: list[StepRecorder] = []

    def run(self, run_id: str, recorder: StepRecorder) -> None:
        self.recorders.append(recorder)
        recorder.run_step("load", _call, run_id)

    def discard_expired_runs(self, retention: RunRetention, now: datetime) -> list[str]:
        return []

    def stop_runs(self, timeout_seconds: float) -> list[str]:
        return []

    def start_runs(self) -> None:
        return None

    def find_missing_step_package(self, run_id: str) -> str | None:
        return None

    def discard_unused_outputs(self, unused_since: datetime) -> list[str]:
        return []


@pytest.fixture
def start_with_workflow_runs(
    runtime_for: Callable[..., DurableRuntime], recording_work: Any
) -> Iterator[Callable[[_RecordingWorkflowRuns | None], None]]:
    def start(workflow_runs: _RecordingWorkflowRuns | None) -> None:
        runtime = runtime_for(recording_work())
        start_durable_runtime(replace(runtime, workflow_runs=workflow_runs))

    _calls.clear()
    _step_keys[:] = ["first", "second"]
    yield start
    stop_durable_runtime()


def _run_two_steps(workflow_id: str) -> list[str]:
    with SetWorkflowID(workflow_id):
        answered: list[str] = DBOS.start_workflow(_record_two_steps).get_result()
    return answered


def _replay(workflow_id: str) -> Any:
    return DBOS.fork_workflow(workflow_id, start_step=len(_step_keys) + 1)


def test_a_replay_answers_each_recorded_step_from_its_record_and_calls_it_no_more(
    start_with_workflow_runs: Callable[[_RecordingWorkflowRuns | None], None],
) -> None:
    # Arrange
    start_with_workflow_runs(None)
    first = _run_two_steps("two-steps")

    # Act
    replayed = _replay("two-steps").get_result()

    # Assert
    assert replayed == first == ["first answered", "second answered"]
    assert _calls == ["first", "second"]


def test_a_replay_answers_a_recorded_async_step_from_its_record_and_calls_it_no_more(
    start_with_workflow_runs: Callable[[_RecordingWorkflowRuns | None], None],
) -> None:
    # Arrange
    start_with_workflow_runs(None)
    with SetWorkflowID("async-step"):
        first = DBOS.start_workflow(_record_an_async_step).get_result()

    # Act
    replayed = DBOS.fork_workflow("async-step", start_step=2).get_result()

    # Assert
    assert replayed == first == "async answered"
    assert _calls == ["async"]


def test_a_replay_that_meets_another_step_key_at_a_recorded_place_raises(
    start_with_workflow_runs: Callable[[_RecordingWorkflowRuns | None], None],
) -> None:
    # Arrange
    start_with_workflow_runs(None)
    _run_two_steps("two-steps")
    _step_keys[1] = "renamed"

    # Act
    replay = _replay("two-steps")

    # Assert
    with pytest.raises(Exception, match="renamed") as raised:
        replay.get_result()
    assert not isinstance(raised.value, StepNotRecordedError)
    assert _calls == ["first", "second"]


@DBOS.workflow()
def _submit_a_solve_in_a_step(jobs_url: str) -> None:
    store = SqliteRunStore(jobs_url)
    job_id = store.create_job("run-1")
    executor = DbosExecutor(
        store, DurableConfig().retry_policy, DurableConfig().storage_retry_policy
    )
    stored = StoredVersionInput.model_validate(
        {"network": {"project": "acme", "name": "example-1", "version_id": "v1"}}
    )
    DbosStepRecorder().run_step(
        "solve", executor.submit_solve, job_id, stored, NewVersionTarget(), {}
    )


def test_a_solve_submitted_inside_a_recorded_step_starts_a_workflow_of_its_own(
    start_with_workflow_runs: Callable[[_RecordingWorkflowRuns | None], None],
    jobs_url: str,
) -> None:
    # Arrange
    start_with_workflow_runs(None)

    # Act
    with SetWorkflowID("submits-a-solve"):
        DBOS.start_workflow(_submit_a_solve_in_a_step, jobs_url).get_result()

    # Assert
    job = SqliteRunStore(jobs_url).list_pending_dispatches()
    solves = [
        DBOS.get_workflow_status(pending.workflow_id)
        for pending in job
        if pending.workflow_id is not None
    ]
    assert solves, "no solve was dispatched"
    assert all(solve is not None and solve.parent_workflow_id is None for solve in solves)


def test_a_workflow_run_runs_through_the_bound_engine_with_a_durable_recorder(
    start_with_workflow_runs: Callable[[_RecordingWorkflowRuns | None], None],
) -> None:
    # Arrange
    workflow_runs = _RecordingWorkflowRuns()
    start_with_workflow_runs(workflow_runs)

    # Act
    DbosWorkflowRunExecutor().submit_workflow_run("run-7")

    # Assert
    workflow_id = build_run_workflow_id("run-7")
    _wait_for_the_end(workflow_id)
    assert [type(recorder) for recorder in workflow_runs.recorders] == [DbosStepRecorder]
    steps = DBOS.list_workflow_steps(workflow_id)
    assert [step["function_name"] for step in steps] == ["load"]


def test_a_workflow_run_in_a_runtime_with_no_engine_fails(
    start_with_workflow_runs: Callable[[_RecordingWorkflowRuns | None], None],
) -> None:
    # Arrange
    start_with_workflow_runs(None)

    # Act
    DbosWorkflowRunExecutor().submit_workflow_run("run-8")

    # Assert
    handle: WorkflowHandle[None] = DBOS.retrieve_workflow(build_run_workflow_id("run-8"))
    with pytest.raises(WorkflowRunsNotBoundError):
        handle.get_result()


def _wait_for_the_end(workflow_id: str) -> None:
    deadline = time.monotonic() + _TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        status = DBOS.get_workflow_status(workflow_id)
        if status is not None and status.status == WorkflowStatusString.SUCCESS.value:
            return
        time.sleep(0.02)
    raise AssertionError(f"workflow {workflow_id!r} did not succeed")


_released = threading.Event()
_started = threading.Event()
_raised: list[BaseException] = []


def _wait_for_release() -> str:
    _started.set()
    _released.wait(_TIMEOUT_SECONDS)
    return "released"


async def _wait_for_release_later() -> str:
    return await asyncio.to_thread(_wait_for_release)


@DBOS.workflow()
def _record_a_step_that_waits() -> None:
    try:
        DbosStepRecorder().run_step("wait", _wait_for_release)
    except Exception as error:
        _raised.append(error)


@DBOS.workflow()
def _record_an_async_step_that_waits() -> None:
    with asyncio.Runner() as runner:
        try:
            runner.run(DbosStepRecorder().run_async_step("wait", _wait_for_release_later))
        except Exception as error:
            _raised.append(error)
        runner.get_loop().set_default_executor(ThreadPoolExecutor())


@DBOS.workflow()
def _record_a_step_after_a_wait() -> None:
    _wait_for_release()
    try:
        DbosStepRecorder().run_step("after", _call, "after")
    except Exception as error:
        _raised.append(error)


@pytest.mark.parametrize(
    ("workflow", "step_key"),
    [
        (_record_a_step_that_waits, "wait"),
        (_record_an_async_step_that_waits, "wait"),
        (_record_a_step_after_a_wait, "after"),
    ],
    ids=["a step", "an async step", "a step that starts after the stop"],
)
def test_a_step_after_the_runtime_stops_raises_that_its_record_is_not_kept(
    start_with_workflow_runs: Callable[[_RecordingWorkflowRuns | None], None],
    workflow: Callable[[], None],
    step_key: str,
) -> None:
    # Arrange
    _started.clear()
    _released.clear()
    _raised.clear()
    start_with_workflow_runs(None)
    DBOS.start_workflow(workflow)
    assert _started.wait(_TIMEOUT_SECONDS)
    stop_durable_runtime()

    # Act
    _released.set()

    # Assert
    _wait_until(lambda: bool(_raised))
    (raised,) = _raised
    assert isinstance(raised, StepNotRecordedError)
    assert raised.step_key == step_key


def _wait_until(predicate: Callable[[], bool]) -> None:
    deadline = time.monotonic() + _TIMEOUT_SECONDS
    while not predicate():
        if time.monotonic() > deadline:
            raise AssertionError("condition not met within the time limit")
        time.sleep(0.02)
