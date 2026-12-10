from __future__ import annotations

import asyncio
import threading
import weakref
from collections.abc import Awaitable, Callable
from concurrent.futures import Future
from functools import partial

import anyio
import pytest
from anyio.from_thread import BlockingPortal, start_blocking_portal

from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor.errors import QueryTooLargeError, ReadBudgetFullError
from tz_ps_conductor.read_limits import BYTES_PER_HELD_NUMBER, ReadBudget, ReadLimits


class _HeldRead:
    """A read that runs until ``release`` is set."""

    def __init__(self) -> None:
        self.release = threading.Event()
        self.is_running = False

    def __call__(self) -> str:
        self.is_running = True
        self.release.wait(TIMEOUT_SECONDS)
        return "held"


async def _run_in_scope(scope: anyio.CancelScope, read: Awaitable[object]) -> None:
    with scope:
        await read


class _Outcome:
    def __init__(self) -> None:
        self.answers: list[str] = []
        self.is_done = False

    async def run_read(self, budget: ReadBudget, size_bytes: int) -> None:
        self.answers.append(await budget.run_read(size_bytes, lambda: "second"))
        self.is_done = True


def _start_read(
    portal: BlockingPortal, budget: ReadBudget, size_bytes: int, answer: str
) -> Future[str]:
    return portal.start_task_soon(budget.run_read, size_bytes, lambda: answer)


def _start_held_read(
    portal: BlockingPortal, budget: ReadBudget, size_bytes: int
) -> tuple[_HeldRead, Future[str]]:
    held = _HeldRead()
    started = portal.start_task_soon(budget.run_read, size_bytes, held)
    wait_until(lambda: held.is_running, "the held read")
    return held, started


def test_a_read_that_fits_the_budget_runs_at_once() -> None:
    # Arrange
    budget = ReadBudget(100)

    # Act
    with start_blocking_portal() as portal:
        answer = portal.call(budget.run_read, 100, lambda: "read")

    # Assert
    assert answer == "read"


def test_a_read_waits_until_its_bytes_are_free_then_runs() -> None:
    # Arrange
    budget = ReadBudget(100)

    # Act
    with start_blocking_portal() as portal:
        held, first = _start_held_read(portal, budget, 60)
        second = _start_read(portal, budget, 60, "second")
        wait_until(lambda: second.done() or budget.waiting_reads == 1, "the second read")
        was_waiting = not second.done()
        held.release.set()
        answers = [first.result(TIMEOUT_SECONDS), second.result(TIMEOUT_SECONDS)]

    # Assert
    assert was_waiting
    assert answers == ["held", "second"]


def test_a_small_read_does_not_start_ahead_of_a_larger_read_that_waits() -> None:
    """The small read fits beside the first held read, but the larger read asked first, and
    the two together do not fit."""
    # Arrange
    budget = ReadBudget(100)
    started: list[str] = []
    larger_read = _HeldRead()

    def run_larger() -> str:
        started.append("larger")
        return larger_read()

    def run_small() -> str:
        started.append("small")
        return "small"

    # Act
    with start_blocking_portal() as portal:
        held, first = _start_held_read(portal, budget, 60)
        larger = portal.start_task_soon(budget.run_read, 70, run_larger)
        wait_until(lambda: budget.waiting_reads == 1, "the larger read waiting")
        small = portal.start_task_soon(budget.run_read, 40, run_small)
        wait_until(lambda: small.done() or budget.waiting_reads == 2, "the small read")
        held.release.set()
        wait_until(lambda: larger_read.is_running, "the larger read")
        larger_read.release.set()
        answers = [future.result(TIMEOUT_SECONDS) for future in (first, larger, small)]

    # Assert
    assert started == ["larger", "small"]
    assert answers == ["held", "held", "small"]


def test_a_cancelled_read_that_waits_lets_the_reads_behind_it_start() -> None:
    # Arrange
    budget = ReadBudget(100)

    # Act
    with start_blocking_portal() as portal:
        held, first = _start_held_read(portal, budget, 60)
        larger = _start_read(portal, budget, 50, "larger")
        wait_until(lambda: budget.waiting_reads == 1, "the larger read waiting")
        small = _start_read(portal, budget, 30, "small")
        wait_until(lambda: budget.waiting_reads == 2, "the small read waiting")
        larger.cancel()
        answer = small.result(TIMEOUT_SECONDS)
        was_held_running = not first.done()
        held.release.set()

    # Assert
    assert answer == "small"
    assert was_held_running


def _run_named(started: list[str], name: str) -> str:
    started.append(name)
    return name


class _CancelledOnGrant(ReadBudget):
    """Cancels ``waiter`` in the step that frees bytes for it, before it can resume."""

    waiter: asyncio.Task[str] | None = None

    def _remove_reservation(self, size_bytes: int) -> None:
        super()._remove_reservation(size_bytes)
        if self.waiter is not None:
            self.waiter.cancel()
            self.waiter = None


def test_a_read_cancelled_as_its_bytes_are_granted_gives_them_back() -> None:
    async def run_scenario() -> tuple[str, list[str]]:
        budget = _CancelledOnGrant(100)
        held = _HeldRead()
        started: list[str] = []
        first = asyncio.create_task(budget.run_read(60, held))
        larger = asyncio.create_task(budget.run_read(50, partial(_run_named, started, "larger")))
        await anyio.to_thread.run_sync(wait_until, lambda: budget.waiting_reads == 1)
        budget.waiter = larger
        held.release.set()
        await first
        with pytest.raises(asyncio.CancelledError):
            await larger
        with anyio.fail_after(TIMEOUT_SECONDS):
            return await budget.run_read(100, lambda: "whole"), started

    # Act
    answer, started = asyncio.run(run_scenario())

    # Assert
    assert answer == "whole"
    assert started == []


def test_a_read_cancelled_through_anyio_keeps_its_bytes_until_its_thread_ends() -> None:
    async def run_scenario() -> tuple[bool, list[str]]:
        budget = ReadBudget(100)
        held = _HeldRead()
        async with anyio.create_task_group() as group:
            first_scope = anyio.CancelScope()
            group.start_soon(_run_in_scope, first_scope, budget.run_read(60, held))
            await anyio.to_thread.run_sync(wait_until, lambda: held.is_running)
            first_scope.cancel()
            second = _Outcome()
            group.start_soon(second.run_read, budget, 60)
            await anyio.to_thread.run_sync(
                wait_until, lambda: second.is_done or budget.waiting_reads == 1
            )
            was_waiting = not second.is_done
            held.release.set()
        return was_waiting, second.answers

    # Act
    was_waiting, answers = anyio.run(run_scenario)

    # Assert
    assert was_waiting
    assert answers == ["second"]


def test_a_read_cancelled_by_asyncio_keeps_its_bytes_until_its_thread_ends() -> None:
    async def run_scenario() -> tuple[bool, str]:
        budget = ReadBudget(100)
        held = _HeldRead()
        first = asyncio.create_task(budget.run_read(60, held))
        await anyio.to_thread.run_sync(wait_until, lambda: held.is_running)
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        second = asyncio.create_task(budget.run_read(60, lambda: "second"))
        await anyio.to_thread.run_sync(
            wait_until, lambda: second.done() or budget.waiting_reads == 1
        )
        was_waiting = not second.done()
        held.release.set()
        return was_waiting, await second

    # Act
    was_waiting, answer = asyncio.run(run_scenario())

    # Assert
    assert was_waiting
    assert answer == "second"


def test_a_read_whose_caller_leaves_before_a_thread_takes_it_never_runs() -> None:
    async def run_scenario() -> tuple[str, bool]:
        budget = ReadBudget(100)
        threads = anyio.to_thread.current_default_thread_limiter()
        threads.total_tokens = 1
        blocker, abandoned = _HeldRead(), _HeldRead()
        abandoned.release.set()
        blocking = asyncio.create_task(anyio.to_thread.run_sync(blocker))
        waiting = asyncio.create_task(budget.run_read(60, abandoned))
        await anyio.to_thread.run_sync(
            wait_until,
            lambda: blocker.is_running and threads.statistics().tasks_waiting == 1,
            limiter=anyio.CapacityLimiter(1),
        )
        waiting.cancel()
        with pytest.raises(asyncio.CancelledError):
            await waiting
        blocker.release.set()
        await blocking
        with anyio.fail_after(TIMEOUT_SECONDS):
            return await budget.run_read(100, lambda: "whole"), abandoned.is_running

    # Act
    answer, has_abandoned_run = asyncio.run(run_scenario())

    # Assert
    assert answer == "whole"
    assert not has_abandoned_run


class _ReadValues:
    pass


class _FailedReadError(Exception):
    pass


def test_a_failed_read_holds_none_of_its_values_once_it_ends() -> None:
    """Its bytes are free once it ends, so the error that reports it must not keep what the
    read held alive."""
    # Arrange
    budget = ReadBudget(100)
    held: list[weakref.ref[_ReadValues]] = []

    def read() -> None:
        values = _ReadValues()
        held.append(weakref.ref(values))
        raise _FailedReadError

    # Act
    with start_blocking_portal() as portal, pytest.raises(_FailedReadError) as raised:
        portal.call(budget.run_read, 100, read)

    # Assert
    assert raised.value is not None
    assert held[0]() is None


class _ReportedReadError(Exception):
    pass


def _raise_as_cause(error: _FailedReadError) -> None:
    raise _ReportedReadError from error


def _raise_in_context(_: _FailedReadError) -> None:
    raise _ReportedReadError


@pytest.mark.parametrize("report", [_raise_as_cause, _raise_in_context])
def test_a_read_that_fails_through_a_chained_error_holds_none_of_its_values(
    report: Callable[[_FailedReadError], None],
) -> None:
    # Arrange
    budget = ReadBudget(100)
    held: list[weakref.ref[_ReadValues]] = []

    def divide() -> None:
        values = _ReadValues()
        held.append(weakref.ref(values))
        raise _FailedReadError

    def read() -> None:
        try:
            divide()
        except _FailedReadError as error:
            report(error)

    # Act
    with start_blocking_portal() as portal, pytest.raises(_ReportedReadError):
        portal.call(budget.run_read, 100, read)

    # Assert
    assert held[0]() is None


def test_a_read_that_fails_through_an_error_group_holds_none_of_its_values() -> None:
    """The group is raised after the handler ends, so only its members reach the error."""
    # Arrange
    budget = ReadBudget(100)
    held: list[weakref.ref[_ReadValues]] = []

    def divide() -> None:
        values = _ReadValues()
        held.append(weakref.ref(values))
        raise _FailedReadError

    def read() -> None:
        failures: list[Exception] = []
        try:
            divide()
        except _FailedReadError as error:
            failures.append(error)
        raise ExceptionGroup("the read failed", failures)

    # Act
    with start_blocking_portal() as portal, pytest.raises(ExceptionGroup):
        portal.call(budget.run_read, 100, read)

    # Assert
    assert held[0]() is None


def test_a_read_reserves_the_duckdb_limit_and_its_numbers() -> None:
    # Arrange
    limits = ReadLimits(budget_bytes=10_000, duckdb_memory_limit_bytes=1_000)

    # Act
    reserved = limits.calculate_reservation_bytes(4)

    # Assert
    assert reserved == 1_000 + 4 * BYTES_PER_HELD_NUMBER


def test_a_read_of_the_largest_numbers_the_budget_holds_is_allowed() -> None:
    # Arrange
    limits = ReadLimits(1_000 + 10 * BYTES_PER_HELD_NUMBER, 1_000)

    # Act
    limits.validate_read_size(10)

    # Assert
    assert limits.largest_read_numbers == 10


def test_a_read_of_one_number_more_than_the_budget_holds_is_refused() -> None:
    # Arrange
    limits = ReadLimits(1_000 + 10 * BYTES_PER_HELD_NUMBER, 1_000)

    # Act / Assert
    with pytest.raises(QueryTooLargeError, match="11 numbers, more than the 10"):
        limits.validate_read_size(11)


def test_a_read_on_the_calling_thread_runs_and_frees_its_bytes() -> None:
    # Arrange
    budget = ReadBudget(100)

    # Act
    answers = [budget.run_read_in_this_thread(100, lambda: "first")]
    answers.append(budget.run_read_in_this_thread(100, lambda: "second"))

    # Assert
    assert answers == ["first", "second"]


def test_a_read_on_the_calling_thread_is_refused_while_another_read_holds_the_bytes() -> None:
    """The caller holds the scheduled jobs' one queue slot, so it is refused rather than
    left to wait."""
    # Arrange
    budget = ReadBudget(100)

    # Act
    with start_blocking_portal() as portal:
        held, first = _start_held_read(portal, budget, 60)
        with pytest.raises(ReadBudgetFullError):
            budget.run_read_in_this_thread(60, lambda: "refused")
        held.release.set()
        first.result(TIMEOUT_SECONDS)


def test_a_read_that_waits_starts_once_a_read_on_another_thread_frees_its_bytes() -> None:
    """The waiting read is woken through its own event loop, because the bytes are freed on
    a thread of the job's own."""
    # Arrange
    budget = ReadBudget(100)
    held = _HeldRead()

    # Act
    with start_blocking_portal() as portal:
        reading = threading.Thread(target=budget.run_read_in_this_thread, args=(60, held))
        reading.start()
        wait_until(lambda: held.is_running, "the read on the other thread")
        waiting = _start_read(portal, budget, 60, "waiting")
        wait_until(lambda: budget.waiting_reads == 1, "the waiting read")
        held.release.set()
        answer = waiting.result(TIMEOUT_SECONDS)
        reading.join(TIMEOUT_SECONDS)

    # Assert
    assert answer == "waiting"
