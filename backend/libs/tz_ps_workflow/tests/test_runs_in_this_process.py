"""The runs the engine runs in this process (decision 5 of #1439). A stop refuses every run
that reaches the engine after it, until the next start, and a run whose work still runs in a
thread holds this process until that thread ends.

A run here runs no step: the tests drive the engine's own register, so no store and no step
package is needed.
"""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Callable
from contextlib import suppress

import pytest
from tz_ps_ports import WorkflowRunStoppedError
from tz_ps_testing.workflow_runs import RUN_SECONDS
from tz_ps_workflow._engine import (
    add_run_in_this_process,
    run_in_a_thread,
    start_runs_in_this_process,
    stop_runs_in_this_process,
)

_RUN = "run-1"
# A stop that must answer the runs it could not stop waits this limit out.
_STOP_SECONDS = 0.1
_POLL_SECONDS = 0.02


def test_a_run_that_reaches_the_engine_after_a_stop_is_refused() -> None:
    """A run that entered between the stop and the end of the process would run while
    another process takes it over."""
    # Arrange
    stop_runs_in_this_process(_STOP_SECONDS)

    # Act, Assert
    with pytest.raises(WorkflowRunStoppedError), add_run_in_this_process(_RUN):
        pass


def test_a_start_lets_a_run_in_again() -> None:
    """A deploy stops the runtime and starts it again in one process, so a stop must not
    refuse runs for the life of the process."""
    # Arrange
    stop_runs_in_this_process(_STOP_SECONDS)

    # Act
    start_runs_in_this_process()

    # Assert
    with add_run_in_this_process(_RUN):
        assert stop_runs_in_this_process(_STOP_SECONDS) == [_RUN]


def test_a_thread_of_a_run_that_stops_does_not_start() -> None:
    """The stop chooses whether to cancel a run's wait by the threads the run holds then, so
    a thread that starts after that choice would run on while the stop reports the run as
    stopped."""
    # Arrange
    work_done: list[str] = []

    with add_run_in_this_process(_RUN):
        assert stop_runs_in_this_process(_STOP_SECONDS) == [_RUN]

        # Act
        with pytest.raises(WorkflowRunStoppedError):
            asyncio.run(run_in_a_thread(lambda: work_done.append("ran")))

    # Assert
    assert work_done == []


def test_a_run_whose_thread_outlives_its_step_is_still_work_of_this_process() -> None:
    """A cancel of the wait on a thread does not end the thread, so the run stays work of
    this process until the thread ends, and the stop answers it."""
    # Arrange
    started = threading.Event()
    release = threading.Event()

    def wait_in_the_thread() -> None:
        started.set()
        release.wait(RUN_SECONDS)

    # Act
    _stop_waiting_for_the_thread(wait_in_the_thread, started)

    # Assert
    assert stop_runs_in_this_process(_STOP_SECONDS) == [_RUN]
    release.set()
    assert stop_runs_in_this_process(RUN_SECONDS) == []


def test_a_second_hold_on_one_run_keeps_the_thread_of_the_first() -> None:
    """The stop keeps the beat of a run whose thread it could not end, so this process can
    take that run over again before the thread ends. The second hold must not stand in for
    the first: the thread of the first still runs, and a stop that answered nothing would let
    the next process replay the step beside it."""
    # Arrange
    started = threading.Event()
    release = threading.Event()

    def wait_in_the_thread() -> None:
        started.set()
        release.wait(RUN_SECONDS)

    _stop_waiting_for_the_thread(wait_in_the_thread, started)

    # Act
    with add_run_in_this_process(_RUN):
        pass

    # Assert
    assert stop_runs_in_this_process(_STOP_SECONDS) == [_RUN]
    release.set()
    assert stop_runs_in_this_process(RUN_SECONDS) == []


def _stop_waiting_for_the_thread(work: Callable[[], None], started: threading.Event) -> None:
    """Runs the work in a thread of the run, then stops waiting for it and leaves the engine,
    as a cancel of a step does. The loop is closed without the wait for its threads, so the
    work runs on after this call."""
    loop = asyncio.new_event_loop()
    try:
        loop.run_until_complete(_start_the_thread_and_cancel_the_wait(work, started))
    finally:
        loop.close()


async def _start_the_thread_and_cancel_the_wait(
    work: Callable[[], None], started: threading.Event
) -> None:
    with add_run_in_this_process(_RUN):
        waiting = asyncio.ensure_future(run_in_a_thread(work))
        await _wait_until(started.is_set, "the work to start in its thread")
        waiting.cancel()
        with suppress(asyncio.CancelledError):
            await waiting


async def _wait_until(is_ready: Callable[[], bool], waiting_for: str) -> None:
    """The deadline only catches a hang, so no test asserts an absence by waiting it out."""
    deadline = asyncio.get_running_loop().time() + RUN_SECONDS
    while asyncio.get_running_loop().time() < deadline:
        if is_ready():
            return
        await asyncio.sleep(_POLL_SECONDS)
    raise AssertionError(f"waited {RUN_SECONDS:.0f} seconds for {waiting_for}")
