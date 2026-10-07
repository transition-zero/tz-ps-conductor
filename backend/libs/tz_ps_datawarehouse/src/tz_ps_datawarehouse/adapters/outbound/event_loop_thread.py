from __future__ import annotations

import asyncio
import threading
from collections.abc import Coroutine
from typing import Any, TypeVar

_Answer = TypeVar("_Answer")


class EventLoopThread:
    """One event loop that runs for as long as its owner, in a daemon thread of its own.

    Every coroutine of one async warehouse must run on the same loop, because a driver's
    connection pool binds to the loop that opened it.
    """

    def __init__(self) -> None:
        self._loop = asyncio.new_event_loop()
        self._thread = threading.Thread(
            target=self._loop.run_forever, name="tz-ps-warehouse-loop", daemon=True
        )

    def run_until_complete(self, coroutine: Coroutine[Any, Any, _Answer]) -> _Answer:
        """Block the calling thread, even one inside a running event loop, until the
        coroutine finishes on this loop.

        Raises RuntimeError on the loop's own thread, which would otherwise wait forever.
        """
        if threading.current_thread() is self._thread:
            coroutine.close()
            raise RuntimeError("a warehouse call from its own event loop would never finish")
        return asyncio.run_coroutine_threadsafe(coroutine, self._loop).result()

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        if self._thread.is_alive():
            self._loop.call_soon_threadsafe(self._loop.stop)
            self._thread.join()
        if not self._loop.is_closed():
            self._loop.close()
