from __future__ import annotations

import time
from collections.abc import Callable
from pathlib import Path

from tz_ps_ports import DEFAULT_START_UP_SECONDS

# A guard against a hang, not how long a solve should take: on a busy machine a solve in
# a worker process has run past a minute. Do not lower it to make a test fail faster.
TIMEOUT_SECONDS = 180.0
# A solver runtime may spend its whole start-up allowance before its solve begins.
SOLVER_RUNTIME_TIMEOUT_SECONDS = DEFAULT_START_UP_SECONDS + TIMEOUT_SECONDS
_QUIET_SECONDS = 1.0
_POLL_SECONDS = 0.05


def wait_until(
    condition: Callable[[], bool],
    waiting_for: str = "the condition",
    timeout_seconds: float = TIMEOUT_SECONDS,
) -> None:
    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        if condition():
            return
        time.sleep(_POLL_SECONDS)
    raise AssertionError(f"{waiting_for} did not hold in {timeout_seconds:.0f} seconds")


def stops_growing(path: Path) -> bool:
    before = path.stat().st_size
    time.sleep(_QUIET_SECONDS)
    return path.stat().st_size == before
