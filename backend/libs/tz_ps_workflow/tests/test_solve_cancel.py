"""A cancel of a workflow run stops the solve that the run waits on.

Decision 6 of #1439 refines decision 29 of #956, which let a solve in progress run to its
end. The stand-in runner answers the three calls that awaiting a `SolveRun` makes, so the
test names no solver and runs no solve.
"""

from __future__ import annotations

import asyncio
from concurrent.futures import Future
from contextlib import suppress
from dataclasses import dataclass, field
from typing import Final, cast

import pytest
from tz_ps_models import Outcome
from tz_ps_runner import AttemptCompletion, Runner, RunWritingResultsError, SolveRun
from tz_ps_testing.workflow_runs import RUN_SECONDS
from tz_ps_workflow._engine import CurrentStep, RunCancelledError
from tz_ps_workflow.steps import _solve_unless_cancelled

_RUN = "run-1"

_JOB = "job-1"

_CANCELLED = Outcome.build_cancelled()

# Long enough for the step to reach its wait, and for a cancel to take effect.
_SETTLE_SECONDS: Final = 0.2


@dataclass
class _StandInRunner:
    """The three calls that awaiting a ``SolveRun`` makes, and the cancel."""

    outcome: Outcome | None = None
    refuses_the_cancel: bool = False
    cancels: list[str] = field(default_factory=list)
    completion: Future[Outcome] = field(default_factory=Future)

    def build_attempt_completion(self, run_id: str) -> AttemptCompletion:
        return AttemptCompletion(job_id=_JOB, future=self.completion)

    def find_outcome(self, run_id: str) -> Outcome | None:
        return self.outcome

    def discard_waiter(self, job_id: str) -> None:
        return None

    def cancel(self, run_id: str) -> None:
        if self.refuses_the_cancel:
            # The run is writing its results, so it ends on its own a moment later.
            self._end_the_solve(Outcome.build_success())
            raise RunWritingResultsError(run_id)
        self.cancels.append(run_id)
        self._end_the_solve(_CANCELLED)

    def _end_the_solve(self, outcome: Outcome) -> None:
        self.outcome = outcome
        self.completion.set_result(outcome)


def _build_run(runner: _StandInRunner) -> SolveRun:
    return SolveRun(_RUN, cast(Runner, runner), poll_seconds=0.01)


def _build_step(is_cancel_requested: bool) -> CurrentStep:
    return CurrentStep(_RUN, "solve", {}, lambda: is_cancel_requested)


def _wait(runner: _StandInRunner, *, is_cancel_requested: bool) -> None:
    asyncio.run(
        asyncio.wait_for(
            _solve_unless_cancelled(_build_run(runner), _build_step(is_cancel_requested)),
            timeout=RUN_SECONDS,
        )
    )


def test_a_solve_that_ends_first_is_not_cancelled() -> None:
    # Arrange
    runner = _StandInRunner(outcome=Outcome.build_success())

    # Act
    _wait(runner, is_cancel_requested=False)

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


def test_a_solve_that_began_to_write_its_results_runs_to_its_end() -> None:
    """The run refuses the cancel, so the step waits for the solve and keeps its result; the
    run stops before its next step, as decision 29 of #956 left it."""
    # Arrange
    runner = _StandInRunner(refuses_the_cancel=True)

    # Act
    _wait(runner, is_cancel_requested=True)

    # Assert
    assert runner.cancels == []
    assert runner.outcome == Outcome.build_success()


def test_a_cancel_of_the_step_itself_leaves_no_solve_task_behind() -> None:
    """A take-over or a shutdown cancels the step task. ``asyncio.wait`` does not stop the
    task it watches, so the solve task outlives the step and polls the runner for good. The
    network run keeps going on purpose: another process can take the run over."""
    # Arrange
    runner = _StandInRunner()

    # Act
    left_behind = asyncio.run(_cancel_the_step_while_it_solves(runner))

    # Assert
    assert left_behind == []
    assert runner.cancels == []


async def _cancel_the_step_while_it_solves(runner: _StandInRunner) -> list[str]:
    step = asyncio.ensure_future(
        _solve_unless_cancelled(_build_run(runner), _build_step(is_cancel_requested=False))
    )
    await asyncio.sleep(_SETTLE_SECONDS)
    step.cancel()
    with suppress(asyncio.CancelledError):
        await step
    await asyncio.sleep(_SETTLE_SECONDS)
    here = asyncio.current_task()
    return [
        _name_the_coroutine(task)
        for task in asyncio.all_tasks()
        if task is not here and not task.done()
    ]


def _name_the_coroutine(task: asyncio.Task[object]) -> str:
    coroutine = task.get_coro()
    return str(getattr(coroutine, "__qualname__", coroutine))
