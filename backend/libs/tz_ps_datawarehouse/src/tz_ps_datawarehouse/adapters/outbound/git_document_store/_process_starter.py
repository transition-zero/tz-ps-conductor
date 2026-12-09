from __future__ import annotations

import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Final

_THREAD_NAME: Final = "git-process-starter"

_lock = threading.Lock()
_starter: ThreadPoolExecutor | None = None


def start_the_process_starter() -> None:
    """Start the one thread that starts every long-lived git process, from a thread at the
    priority the server serves requests at.

    On Linux the nice value belongs to the thread, and a child process takes the nice value
    of the thread that started it. A background job runs its part on a thread of the lowest
    priority, and the shared reader is started again whenever ``packed-refs`` moves, so a
    reader that job started would answer every request at the lowest priority.
    """
    _get_the_starter()


def run_on_the_starter_thread[T](start: Callable[[], T]) -> T:
    return _get_the_starter().submit(start).result()


def _get_the_starter() -> ThreadPoolExecutor:
    global _starter
    with _lock:
        if _starter is None:
            starter = ThreadPoolExecutor(max_workers=1, thread_name_prefix=_THREAD_NAME)
            # Started here, so the thread takes this thread's priority and not that of
            # whichever thread first asks for a git process.
            starter.submit(_hold_the_thread).result()
            _starter = starter
        return _starter


def _hold_the_thread() -> None:
    return None
