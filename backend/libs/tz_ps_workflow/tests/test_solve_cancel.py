"""A cancel of a workflow run stops the solve that the run waits on (decision 6 of #1439).

The stand-in runner answers the three calls that awaiting a `SolveRun` makes, so the test
names no solver and runs no solve.
"""

from __future__ import annotations

import asyncio
import threading
import time
from collections.abc import Callable
from concurrent.futures import Future
from contextlib import suppress
from dataclasses import dataclass, field
from typing import Final, cast

import pytest
from tz_ps_datawarehouse import StorageTimeoutError, WorkflowRunStore
from tz_ps_models import Outcome
from tz_ps_ports import ObjectStore, WorkflowRunStoppedError
from tz_ps_runner import (
    AttemptCompletion,
    RunFinishedError,
    Runner,
    RunWritingResultsError,
    SolveRun,
)
from tz_ps_testing.workflow_runs import RUN_SECONDS
from tz_ps_workflow import steps
from tz_ps_workflow._engine import (
    CurrentStep,
    RunCancelledError,
    set_run_in_this_process,
    stop_runs_in_this_process,
)
from tz_ps_workflow.steps import _solve_unless_cancelled

_RUN = "run-1"

_JOB = "job-1"

_CANCELLED = Outcome.build_cancelled()

_POLL_SECONDS: Final = 0.02

# How long a run that refuses the cancel takes to end on its own.
_END_SECONDS: Final = 0.05


@dataclass
class _StandInRunner:
    """The three calls that awaiting a ``SolveRun`` makes, and the cancel."""

    outcome: Outcome | None = None
    refusal: Exception | None = None
    read_failure: Exception | None = None
    # How many of the first asks for the cancel fail, as a store under load fails them.
    cancel_failures: int = 0
    cancel_asks: int = 0
    cancels: list[str] = field(default_factory=list)
    started: list[str] = field(default_factory=list)
    discarded: list[str] = field(default_factory=list)
    completion: Future[Outcome] = field(default_factory=Future)

    def build_attempt_completion(self, run_id: str) -> AttemptCompletion:
        self.started.append(run_id)
        return AttemptCompletion(job_id=_JOB, future=self.completion)

    def find_outcome(self, run_id: str) -> Outcome | None:
        if self.read_failure is not None and self.cancels:
            raise self.read_failure
        return self.outcome

    def discard_waiter(self, job_id: str) -> None:
        self.discarded.append(job_id)

    def cancel(self, run_id: str) -> None:
        self.cancel_asks += 1
        if self.cancel_asks <= self.cancel_failures:
            raise StorageTimeoutError
        if self.refusal is not None:
            # The run writes its results or has already finished, so it ends on its own,
            # after this call: a step that does not wait for it reads no outcome.
            threading.Timer(_END_SECONDS, self._end_the_solve, [Outcome.build_success()]).start()
            raise self.refusal
        self.cancels.append(run_id)
        self._end_the_solve(_CANCELLED)

    def _end_the_solve(self, outcome: Outcome) -> None:
        self.outcome = outcome
        self.completion.set_result(outcome)


def _build_run(runner: _StandInRunner) -> SolveRun:
    return SolveRun(_RUN, cast(Runner, runner), poll_seconds=0.01)


def _build_step(read_the_cancel: Callable[[], bool]) -> CurrentStep:
    """``_solve_unless_cancelled`` reads only the step key and the cancel question, so the
    two stores are stand-ins that no call reaches."""
    return CurrentStep(
        _RUN,
        "solve",
        {},
        cast(ObjectStore, None),
        cast(WorkflowRunStore, None),
        read_the_cancel,
    )


def _wait(runner: _StandInRunner, *, is_cancel_requested: bool) -> None:
    _wait_for_the_step(runner, _build_step(lambda: is_cancel_requested))


def _wait_for_the_step(runner: _StandInRunner, step: CurrentStep) -> None:
    asyncio.run(
        asyncio.wait_for(_solve_unless_cancelled(_build_run(runner), step), timeout=RUN_SECONDS)
    )


def test_a_solve_that_ends_first_is_not_cancelled() -> None:
    """The cancel is waiting, so the test fails if the step reads the mark before it reads
    the solve that already has its outcome."""
    # Arrange
    runner = _StandInRunner(outcome=Outcome.build_success())

    # Act
    _wait(runner, is_cancel_requested=True)

    # Assert
    assert runner.cancels == []


def test_a_cancel_of_the_run_cancels_the_solve_and_stops_the_step() -> None:
    # Arrange
    runner = _StandInRunner()

    # Act
    with pytest.raises(RunCancelledError) as stopped:
        _wait(runner, is_cancel_requested=True)

    # Assert
    assert runner.cancels == [_RUN]
    assert "'solve'" in str(stopped.value)


def test_a_cancel_the_store_cannot_record_is_asked_for_again(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """``Runner.cancel`` records the cancel before it stops the work, so a store error there
    must not end the step: the solve would run on with no cancel, and the run would end
    failed where the user cancelled it. The next poll asks again."""
    # Arrange
    monkeypatch.setattr(steps, "_CANCEL_POLL_SECONDS", _POLL_SECONDS)
    runner = _StandInRunner(cancel_failures=1)

    # Act
    with pytest.raises(RunCancelledError):
        _wait(runner, is_cancel_requested=True)

    # Assert
    assert runner.cancel_asks == 2
    assert runner.cancels == [_RUN]


def test_a_cancelled_solve_that_cannot_report_its_end_still_stops_the_step() -> None:
    """``Runner.cancel`` recorded the cancel, so a read of the run that fails after it must
    not end the step, and the run, as failed."""
    # Arrange
    runner = _StandInRunner(read_failure=StorageTimeoutError())

    # Act
    with pytest.raises(RunCancelledError):
        _wait(runner, is_cancel_requested=True)

    # Assert
    assert runner.cancels == [_RUN]


def test_a_cancel_the_store_cannot_answer_leaves_the_solve_running(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The cancel is read from the workflow run store, so a timeout of that store must not
    fail the step while its solve runs: the solve would run on with nothing to take its
    result. The read here ends the solve, so the step answers only if the failed read left
    it waiting."""
    # Arrange
    monkeypatch.setattr(steps, "_CANCEL_POLL_SECONDS", _POLL_SECONDS)
    runner = _StandInRunner()

    def read_the_cancel() -> bool:
        runner._end_the_solve(Outcome.build_success())
        raise StorageTimeoutError

    # Act
    _wait_for_the_step(runner, _build_step(read_the_cancel))

    # Assert
    assert runner.cancels == []
    assert runner.outcome == Outcome.build_success()


def test_a_solve_that_began_to_write_its_results_runs_to_its_end() -> None:
    """The run refuses the cancel, so the step waits for the solve and keeps its result; the
    run stops before its next step, as decision 29 of #956 left it."""
    # Arrange
    runner = _StandInRunner(refusal=RunWritingResultsError(_RUN))

    # Act
    _wait(runner, is_cancel_requested=True)

    # Assert
    assert runner.cancels == []
    assert runner.outcome == Outcome.build_success()


def test_a_cancel_of_the_step_itself_stops_its_wait_and_leaves_the_solve_running() -> None:
    """A take-over or a shutdown cancels the step task. ``asyncio.wait`` does not stop the
    task it watches, so the wait outlives the step and polls the runner for good. Stopping
    it discards its waiter, which is the signal this test waits for. The network run keeps
    going on purpose: another process can take the run over."""
    # Arrange
    runner = _StandInRunner()

    # Act
    asyncio.run(_cancel_the_step_while_it_solves(runner))

    # Assert
    assert runner.discarded == [_JOB]
    assert runner.cancels == []


async def _cancel_the_step_while_it_solves(runner: _StandInRunner) -> None:
    step = asyncio.ensure_future(
        _solve_unless_cancelled(_build_run(runner), _build_step(lambda: False))
    )
    await _wait_until(lambda: runner.started != [], "the solve to start")
    step.cancel()
    with suppress(asyncio.CancelledError):
        await step
    await _wait_until(lambda: runner.discarded != [], "the solve to discard its waiter")


async def _wait_until(is_ready: Callable[[], bool], waiting_for: str) -> None:
    """The deadline only catches a hang, so no test asserts an absence by waiting it out."""
    deadline = time.monotonic() + RUN_SECONDS
    while time.monotonic() < deadline:
        if is_ready():
            return
        await asyncio.sleep(_POLL_SECONDS)
    raise AssertionError(f"waited {RUN_SECONDS:.0f} seconds for {waiting_for}")


def test_a_solve_step_of_a_run_that_stops_leaves_its_step(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The engine awaits this step itself, so the step's own thread work goes through the
    engine: a stop of this process then reaches the step, which records nothing and leaves the
    run to the process that takes it over."""
    # Arrange
    monkeypatch.setattr(steps, "_CANCEL_POLL_SECONDS", _POLL_SECONDS)
    runner = _StandInRunner()

    # Act
    with set_run_in_this_process(_RUN):
        assert stop_runs_in_this_process(_POLL_SECONDS) == [_RUN]
        with pytest.raises(WorkflowRunStoppedError):
            _wait(runner, is_cancel_requested=False)

    # Assert
    assert runner.cancels == []


def test_a_solve_that_finished_before_the_cancel_keeps_its_result() -> None:
    """``Runner.cancel`` raises ``RunFinishedError`` for a run that already succeeded, which
    a solve can do between the step's last check and its cancel. The result stands, and the
    step is not a failure."""
    # Arrange
    runner = _StandInRunner(refusal=RunFinishedError(_RUN, "SUCCEEDED"))

    # Act
    _wait(runner, is_cancel_requested=True)

    # Assert
    assert runner.cancels == []
    assert runner.outcome == Outcome.build_success()
