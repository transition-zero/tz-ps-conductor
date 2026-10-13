from __future__ import annotations

import asyncio
import logging
import threading
from collections.abc import Coroutine
from typing import Any, Self, TypeVar

_Answer = TypeVar("_Answer")

logger = logging.getLogger(__name__)

STOP_SECONDS = 10.0
"""How long the end of the ``with`` block waits for a call that still runs on the loop."""


class EventLoopThread:
    """Never run a call with ``asyncio.run``: a driver's connection pool binds to the loop
    that opened it, so every call of one warehouse must run on this one loop."""

    def __init__(self) -> None:
        self._loop = asyncio.new_event_loop()
        self._thread = threading.Thread(target=self._run, name="tz-ps-warehouse-loop", daemon=True)

    def __enter__(self) -> Self:
        self._thread.start()
        return self

    def __exit__(self, *exception: object) -> None:
        """Leaves a loop that a call still blocks to end with the process, since the thread
        is a daemon, rather than wait for it."""
        if self._thread.is_alive():
            self._loop.call_soon_threadsafe(self._loop.stop)
            self._thread.join(timeout=STOP_SECONDS)
        if self._thread.is_alive():
            logger.warning("the warehouse event loop is still busy, so it ends with the process")
            return
        if not self._loop.is_closed():
            self._loop.close()

    def _run(self) -> None:
        self._loop.run_forever()
        self._loop.run_until_complete(_cancel_running_calls())
        self._loop.run_until_complete(self._loop.shutdown_asyncgens())

    def run_until_complete(
        self, coroutine: Coroutine[Any, Any, _Answer], timeout: float | None = None
    ) -> _Answer:
        """Raises TimeoutError, and cancels the call, when ``timeout`` seconds pass first."""
        if threading.current_thread() is self._thread:
            coroutine.close()
            raise RuntimeError("a warehouse call from its own event loop would never finish")
        if not self._thread.is_alive():
            coroutine.close()
            raise RuntimeError("a warehouse call outside the loop's with block would never finish")
        future = asyncio.run_coroutine_threadsafe(coroutine, self._loop)
        try:
            return future.result(timeout)
        except TimeoutError:
            future.cancel()
            raise


async def _cancel_running_calls() -> None:
    running = asyncio.all_tasks() - {asyncio.current_task()}
    for task in running:
        task.cancel()
    await asyncio.gather(*running, return_exceptions=True)
