from __future__ import annotations

import asyncio
import threading
from collections.abc import Coroutine
from typing import Any, Self, TypeVar

_Answer = TypeVar("_Answer")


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
        if self._thread.is_alive():
            self._loop.call_soon_threadsafe(self._loop.stop)
            self._thread.join()
        if not self._loop.is_closed():
            self._loop.close()

    def _run(self) -> None:
        self._loop.run_forever()
        self._loop.run_until_complete(_cancel_running_calls())
        self._loop.run_until_complete(self._loop.shutdown_asyncgens())

    def run_until_complete(self, coroutine: Coroutine[Any, Any, _Answer]) -> _Answer:
        if threading.current_thread() is self._thread:
            coroutine.close()
            raise RuntimeError("a warehouse call from its own event loop would never finish")
        if not self._thread.is_alive():
            coroutine.close()
            raise RuntimeError("a warehouse call outside the loop's with block would never finish")
        return asyncio.run_coroutine_threadsafe(coroutine, self._loop).result()


async def _cancel_running_calls() -> None:
    running = asyncio.all_tasks() - {asyncio.current_task()}
    for task in running:
        task.cancel()
    await asyncio.gather(*running, return_exceptions=True)
