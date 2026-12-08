from __future__ import annotations

import threading

import anyio
import pytest
from anyio.from_thread import BlockingPortal, start_blocking_portal
from starlette.requests import Request
from starlette.types import Message
from tz_ps_http.disconnects import run_until_disconnected

from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor.read_limits import ReadBudget


class _Client:
    """A client that stays connected until ``disconnect`` is called."""

    def __init__(self, portal: BlockingPortal) -> None:
        self._portal = portal
        self._gone = portal.call(anyio.Event)

    def build_request(self) -> Request:
        return Request({"type": "http"}, self._receive)

    def disconnect(self) -> None:
        self._portal.call(self._gone.set)

    async def _receive(self) -> Message:
        # A message that is ready returns with no await, as a server's own receive does.
        if not self._gone.is_set():
            await self._gone.wait()
        return {"type": "http.disconnect"}


class _HeldRead:
    def __init__(self) -> None:
        self.release = threading.Event()
        self.has_run = False

    def __call__(self) -> str:
        self.has_run = True
        self.release.wait(TIMEOUT_SECONDS)
        return "held"


def _raise_key_error() -> str:
    raise KeyError("the read failed")


def test_a_read_whose_client_leaves_while_it_waits_leaves_the_queue_and_never_runs() -> None:
    # Arrange
    budget = ReadBudget(100)
    held, abandoned = _HeldRead(), _HeldRead()

    # Act
    with start_blocking_portal() as portal:
        first = portal.start_task_soon(budget.run_read, 60, held)
        wait_until(lambda: held.has_run, "the held read")
        client = _Client(portal)
        waiting = portal.start_task_soon(
            run_until_disconnected, client.build_request(), lambda: budget.run_read(60, abandoned)
        )
        wait_until(lambda: budget.waiting_reads == 1, "the second read waiting")
        client.disconnect()
        answer = waiting.result(TIMEOUT_SECONDS)
        waiting_after = budget.waiting_reads
        held.release.set()
        first.result(TIMEOUT_SECONDS)

    # Assert
    assert answer is None
    assert waiting_after == 0
    assert not abandoned.has_run


def test_a_read_whose_client_left_before_it_asked_never_runs() -> None:
    """The client leaves while the route plans, before the watch starts."""
    # Arrange
    budget = ReadBudget(100)
    abandoned = _HeldRead()
    abandoned.release.set()

    # Act
    with start_blocking_portal() as portal:
        client = _Client(portal)
        client.disconnect()
        answer = portal.call(
            run_until_disconnected, client.build_request(), lambda: budget.run_read(60, abandoned)
        )

    # Assert
    assert answer is None
    assert not abandoned.has_run


def test_a_read_whose_client_stays_answers() -> None:
    # Arrange
    budget = ReadBudget(100)

    # Act
    with start_blocking_portal() as portal:
        client = _Client(portal)
        answer = portal.call(
            run_until_disconnected, client.build_request(), lambda: budget.run_read(60, str)
        )

    # Assert
    assert answer == ""


def test_an_error_of_the_read_reaches_the_caller_as_itself() -> None:
    # Arrange
    budget = ReadBudget(100)

    # Act / Assert
    with start_blocking_portal() as portal:
        client = _Client(portal)
        with pytest.raises(KeyError, match="the read failed"):
            portal.call(
                run_until_disconnected,
                client.build_request(),
                lambda: budget.run_read(60, _raise_key_error),
            )
