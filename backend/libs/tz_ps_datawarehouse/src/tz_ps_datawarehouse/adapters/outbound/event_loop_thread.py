from __future__ import annotations

import asyncio
import concurrent.futures
import logging
import threading
from collections.abc import Coroutine
from typing import Any, Self, TypeVar

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.errors import StorageTimeoutError

_Answer = TypeVar("_Answer")

logger = logging.getLogger(__name__)


class EventLoopThread:
    """Never run a call with ``asyncio.run``: a driver's connection pool binds to the loop
    that opened it, so every call of one warehouse must run on this one loop.

    ``stop_seconds`` is how long the end of the ``with`` block waits for a call that still
    runs on the loop. ``call_seconds`` is how long a call may take when its caller names no
    ``timeout``; ``None`` sets no limit."""

    def __init__(self, stop_seconds: float = 10.0, call_seconds: float | None = None) -> None:
        self._stop_seconds = stop_seconds
        self._call_seconds = call_seconds
        self._loop: asyncio.AbstractEventLoop | None = None
        self._thread = threading.Thread(target=self._run, name="tz-ps-warehouse-loop", daemon=True)
        self._lock = threading.Lock()
        self._waiting: set[concurrent.futures.Future[Any]] = set()
        self._is_ending = False

    @property
    def stop_seconds(self) -> float:
        return self._stop_seconds

    def __enter__(self) -> Self:
        self._loop = asyncio.new_event_loop()
        self._thread.start()
        return self

    def __exit__(self, *exception: object) -> None:
        """Leaves a loop that a call still blocks to close once that call ends, or with the
        process, since the thread is a daemon, and cancels each caller that waits for it,
        since a caller thread need not be a daemon."""
        # Refused from here on: a call made while the loop cancels and closes would be left
        # pending on a closed loop, and its caller would wait for it forever.
        with self._lock:
            self._is_ending = True
        if self._loop is not None and self._thread.is_alive():
            self._loop.call_soon_threadsafe(self._loop.stop)
            self._thread.join(timeout=self._stop_seconds)
        if self._thread.is_alive():
            logger.warning("the warehouse event loop is still busy, so it ends with the process")
            self._cancel_waiting_calls()

    def _run(self) -> None:
        # The loop closes on its own thread: a loop left to the garbage collector closes on
        # whichever thread collects it, and on Windows that close can wait forever.
        assert self._loop is not None
        try:
            self._loop.run_forever()
            self._loop.run_until_complete(_cancel_running_calls())
            self._loop.run_until_complete(self._loop.shutdown_asyncgens())
        finally:
            self._loop.close()

    def run_until_complete(
        self, coroutine: Coroutine[Any, Any, _Answer], timeout: float | None = None
    ) -> _Answer:
        """Raises StorageTimeoutError, and cancels the call, when the wait or the call itself
        times out."""
        if threading.current_thread() is self._thread:
            coroutine.close()
            raise RuntimeError("a warehouse call from its own event loop would never finish")
        future = self._submit(coroutine)
        try:
            return future.result(self._call_seconds if timeout is None else timeout)
        except TimeoutError as timed_out:
            future.cancel()
            raise_logged(logger, StorageTimeoutError(), timed_out)

    def _submit(
        self, coroutine: Coroutine[Any, Any, _Answer]
    ) -> concurrent.futures.Future[_Answer]:
        with self._lock:
            if self._loop is None or self._is_ending or not self._thread.is_alive():
                coroutine.close()
                raise RuntimeError(
                    "a warehouse call outside the loop's with block would never finish"
                )
            future = asyncio.run_coroutine_threadsafe(coroutine, self._loop)
            self._waiting.add(future)
        future.add_done_callback(self._discard_waiting_call)
        return future

    def _discard_waiting_call(self, future: concurrent.futures.Future[Any]) -> None:
        with self._lock:
            self._waiting.discard(future)

    def _cancel_waiting_calls(self) -> None:
        with self._lock:
            waiting, self._waiting = self._waiting, set()
        # Outside the lock: cancel runs _discard_waiting_call, which takes it.
        for future in waiting:
            future.cancel()


async def _cancel_running_calls() -> None:
    running = asyncio.all_tasks() - {asyncio.current_task()}
    for task in running:
        task.cancel()
    await asyncio.gather(*running, return_exceptions=True)
