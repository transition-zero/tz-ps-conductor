from __future__ import annotations

import threading
from concurrent.futures import Future

import pytest
from anyio.from_thread import BlockingPortal, start_blocking_portal

from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor.errors import QueryTooLargeError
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
    """The small read fits beside the held one, but the larger read asked first."""
    # Arrange
    budget = ReadBudget(100)

    # Act
    with start_blocking_portal() as portal:
        held, first = _start_held_read(portal, budget, 60)
        larger = _start_read(portal, budget, 50, "larger")
        wait_until(lambda: budget.waiting_reads == 1, "the larger read waiting")
        small = _start_read(portal, budget, 10, "small")
        wait_until(lambda: small.done() or budget.waiting_reads == 2, "the small read")
        was_small_waiting = not small.done()
        held.release.set()
        answers = [future.result(TIMEOUT_SECONDS) for future in (first, larger, small)]

    # Assert
    assert was_small_waiting
    assert answers == ["held", "larger", "small"]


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
