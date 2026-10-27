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

# Held before the limit applies, and more than the limit, so an allocation under the limit
# succeeds only when the limit counts from what the process already holds.
_ALLOCATE_UNDER_THE_LIMIT_WHILE_HOLDING_MORE = f"""
from tz_ps_runner.memory_limit import limit_memory
held_before = bytes({2 * _SMALL_LIMIT_BYTES})
limit_memory({_SMALL_LIMIT_BYTES})
try:
    held = bytearray({_SMALL_LIMIT_BYTES // 2})
except MemoryError:
    raise SystemExit(1)
raise SystemExit(0)
"""


# A margin of 64 MiB: 224 MiB held under a 256 MiB limit leaves 32 MiB, which is near.
_TELL_NEAR_FROM_FAR = f"""
from tz_ps_runner.memory_limit import is_near_the_memory_limit, limit_memory
before_any_limit = is_near_the_memory_limit()
limit_memory({_SMALL_LIMIT_BYTES})
at_the_start = is_near_the_memory_limit()
held = bytes({7 * _SMALL_LIMIT_BYTES // 8})
raise SystemExit(0 if (before_any_limit, at_the_start, is_near_the_memory_limit())
                 == (False, False, True) else 1)
"""


def _run_in_a_process_of_its_own(source: str) -> int:
    # The limit cannot be lifted once it applies.
    completed = subprocess.run(
        [sys.executable, "-c", source], timeout=_TIMEOUT_SECONDS, check=False
    )
    return completed.returncode


def test_an_allocation_over_the_limit_raises_memory_error() -> None:
    assert _run_in_a_process_of_its_own(_ALLOCATE_OVER_THE_LIMIT) == 0


def test_the_limit_counts_from_what_the_process_holds_when_it_applies() -> None:
    assert _run_in_a_process_of_its_own(_ALLOCATE_UNDER_THE_LIMIT_WHILE_HOLDING_MORE) == 0


def test_the_process_is_near_its_limit_only_once_it_holds_almost_all_of_it() -> None:
    assert _run_in_a_process_of_its_own(_TELL_NEAR_FROM_FAR) == 0
