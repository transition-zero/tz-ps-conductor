from __future__ import annotations

import time
from collections.abc import Callable
from pathlib import Path

TIMEOUT_SECONDS = 60.0
_QUIET_SECONDS = 1.0
_POLL_SECONDS = 0.05


def wait_until(condition: Callable[[], bool]) -> None:
    deadline = time.monotonic() + TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        if condition():
            return
        time.sleep(_POLL_SECONDS)
    raise AssertionError("the condition did not hold in time")


def stops_growing(path: Path) -> bool:
    before = path.stat().st_size
    time.sleep(_QUIET_SECONDS)
    return path.stat().st_size == before
