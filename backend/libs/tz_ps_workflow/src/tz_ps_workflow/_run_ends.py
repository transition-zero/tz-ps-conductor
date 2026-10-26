from __future__ import annotations

import threading
from concurrent.futures import Future

_lock = threading.Lock()
_ends: dict[str, Future[None]] = {}


def expect_run_end(run_id: str) -> Future[None]:
    """The future that ``signal_run_end`` sets when this process ends the run."""
    with _lock:
        return _ends.setdefault(run_id, Future())


def find_run_end(run_id: str) -> Future[None] | None:
    with _lock:
        return _ends.get(run_id)


def signal_run_end(run_id: str, error: BaseException | None = None) -> None:
    """Ends the future that a handle in this process waits on, with ``error`` when the store
    did not record the end."""
    with _lock:
        waiting = _ends.pop(run_id, None)
    if waiting is None:
        return
    if error is None:
        waiting.set_result(None)
    else:
        waiting.set_exception(error)
