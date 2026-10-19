from __future__ import annotations

import subprocess
import sys

_TIMEOUT_SECONDS = 60.0
_SMALL_LIMIT_BYTES = 256 * 1024**2

_ALLOCATE_OVER_THE_LIMIT = f"""
from tz_ps_runner.memory_limit import limit_memory
limit_memory({_SMALL_LIMIT_BYTES})
try:
    held = bytearray({4 * _SMALL_LIMIT_BYTES})
except MemoryError:
    raise SystemExit(0)
raise SystemExit(1)
"""


def test_an_allocation_over_the_limit_raises_memory_error() -> None:
    # In a process of its own, because the limit cannot be lifted once it applies.
    completed = subprocess.run(
        [sys.executable, "-c", _ALLOCATE_OVER_THE_LIMIT], timeout=_TIMEOUT_SECONDS, check=False
    )

    assert completed.returncode == 0
