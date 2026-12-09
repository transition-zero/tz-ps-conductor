from __future__ import annotations

import time
from collections.abc import Callable
from pathlib import Path

# A guard against a hang, not how long a solve should take: on a busy machine a solve in
# a worker process has run past a minute. Do not lower it to make a test fail faster.
# A test of the timeout itself, whose subject never ends, may lower it.
TIMEOUT_SECONDS = 180.0
_QUIET_SECONDS = 1.0
_POLL_SECONDS = 0.05


def wait_until(condition: Callable[[], bool], waiting_for: str = "the condition") -> None:
    deadline = time.monotonic() + TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        if condition():
            return
        time.sleep(_POLL_SECONDS)
    raise AssertionError(f"{waiting_for} did not hold in {TIMEOUT_SECONDS:.0f} seconds")


def stops_growing(path: Path) -> bool:
    before = path.stat().st_size
    time.sleep(_QUIET_SECONDS)
    return path.stat().st_size == before
