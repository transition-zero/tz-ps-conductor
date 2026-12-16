from __future__ import annotations

import mmap
import os
import subprocess
import sys
import time

import pytest
from tz_ps_runner import memory_limit

_TIMEOUT_SECONDS = 60.0
_SMALL_LIMIT_BYTES = 256 * 1024**2
_HARD_LIMIT_BYTES = memory_limit._HARD_LIMIT_FACTOR * _SMALL_LIMIT_BYTES

_ALLOCATE_OVER_THE_HARD_LIMIT = f"""
from tz_ps_runner.memory_limit import limit_memory
limit_memory({_SMALL_LIMIT_BYTES})
try:
    held = bytearray({2 * _HARD_LIMIT_BYTES})
except MemoryError:
    raise SystemExit(0)
raise SystemExit(1)
"""

# Held before the limit applies, and more than the limit, so an allocation under the limit
# succeeds only when the limit counts from what the process already holds.
_ALLOCATE_UNDER_THE_LIMIT_WHILE_HOLDING_MORE = f"""
from tz_ps_runner.memory_limit import limit_memory
held_before = bytes({2 * _HARD_LIMIT_BYTES})
limit_memory({_SMALL_LIMIT_BYTES})
try:
    held = bytearray({_SMALL_LIMIT_BYTES // 2})
except MemoryError:
    raise SystemExit(1)
raise SystemExit(0)
"""


# A margin of 64 MiB: an eighth of 256 MiB short of the hard limit leaves 32 MiB, which
# is near.
_TELL_NEAR_FROM_FAR = f"""
from tz_ps_runner.memory_limit import is_near_the_memory_limit, limit_memory
before_any_limit = is_near_the_memory_limit()
limit_memory({_SMALL_LIMIT_BYTES})
at_the_start = is_near_the_memory_limit()
held = bytes({_HARD_LIMIT_BYTES - _SMALL_LIMIT_BYTES // 8})
raise SystemExit(0 if (before_any_limit, at_the_start, is_near_the_memory_limit())
                 == (False, False, True) else 1)
"""

_ANSWER_THE_CEILING_OVER_THE_FOOTPRINT = f"""
import os
from tz_ps_runner.memory_limit import limit_memory, read_footprint
ceiling = limit_memory({_SMALL_LIMIT_BYTES})
over = ceiling - read_footprint(os.getpid())
raise SystemExit(0 if {_SMALL_LIMIT_BYTES * 7 // 8} < over <= {_SMALL_LIMIT_BYTES} else 1)
"""

_COUNT_HELD_MEMORY_FROM_THE_LIMIT = f"""
from tz_ps_runner.memory_limit import limit_memory, read_held_memory_bytes
held_before = bytes({2 * _HARD_LIMIT_BYTES})
limit_memory({_SMALL_LIMIT_BYTES})
raise SystemExit(0 if read_held_memory_bytes() < {_SMALL_LIMIT_BYTES // 8} else 1)
"""


def _run_in_a_process_of_its_own(source: str) -> int:
    # The limit cannot be lifted once it applies.
    completed = subprocess.run(
        [sys.executable, "-c", source], timeout=_TIMEOUT_SECONDS, check=False
    )
    return completed.returncode


def test_an_allocation_over_the_hard_limit_raises_memory_error() -> None:
    assert _run_in_a_process_of_its_own(_ALLOCATE_OVER_THE_HARD_LIMIT) == 0


def test_the_limit_counts_from_what_the_process_holds_when_it_applies() -> None:
    assert _run_in_a_process_of_its_own(_ALLOCATE_UNDER_THE_LIMIT_WHILE_HOLDING_MORE) == 0


def test_the_process_is_near_its_limit_only_once_it_holds_almost_all_of_its_hard_limit() -> None:
    assert _run_in_a_process_of_its_own(_TELL_NEAR_FROM_FAR) == 0


def test_the_held_memory_counts_from_what_the_process_holds_when_the_limit_applies() -> None:
    assert _run_in_a_process_of_its_own(_COUNT_HELD_MEMORY_FROM_THE_LIMIT) == 0


@pytest.mark.skipif(sys.platform == "win32", reason="Windows has no footprint ceiling")
def test_the_footprint_ceiling_is_the_limit_over_what_the_process_uses() -> None:
    assert _run_in_a_process_of_its_own(_ANSWER_THE_CEILING_OVER_THE_FOOTPRINT) == 0


@pytest.mark.skipif(sys.platform == "win32", reason="an anonymous map is not private commit")
def test_the_held_memory_counts_memory_written() -> None:
    # Arrange
    before = memory_limit.read_held_memory_bytes()
    # A map, so its pages go back to the system on close and no later test reuses them.
    region = mmap.mmap(-1, _SMALL_LIMIT_BYTES, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS)

    # Act
    for offset in range(0, _SMALL_LIMIT_BYTES, mmap.PAGESIZE):
        region[offset] = 1
    after_writing = memory_limit.read_held_memory_bytes()

    # Assert
    assert after_writing - before >= _SMALL_LIMIT_BYTES * 7 // 8
    region.close()


@pytest.mark.skipif(sys.platform == "win32", reason="Windows has no footprint ceiling")
def test_the_footprint_counts_memory_written_and_not_memory_reserved() -> None:
    # Arrange
    before = memory_limit.read_footprint(os.getpid())

    # Act
    reserved = mmap.mmap(-1, 4 * _SMALL_LIMIT_BYTES, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS)
    after_reserving = memory_limit.read_footprint(os.getpid())
    written = b"\x01" * _SMALL_LIMIT_BYTES
    after_writing = memory_limit.read_footprint(os.getpid())

    # Assert
    assert after_reserving - before < _SMALL_LIMIT_BYTES // 8
    assert after_writing - after_reserving >= _SMALL_LIMIT_BYTES * 7 // 8
    del written
    reserved.close()


@pytest.mark.skipif(sys.platform == "win32", reason="Windows has no footprint ceiling")
def test_the_footprint_of_another_process_is_read() -> None:
    # Arrange
    child = subprocess.Popen(
        [sys.executable, "-c", f"import sys; held = b'1' * {_SMALL_LIMIT_BYTES}; sys.stdin.read()"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
    )
    try:
        # Act
        found = _wait_for_a_footprint_over(child.pid, _SMALL_LIMIT_BYTES)

        # Assert
        assert found
    finally:
        child.kill()
        child.wait(timeout=_TIMEOUT_SECONDS)


def _wait_for_a_footprint_over(pid: int, size_bytes: int) -> bool:
    deadline = time.monotonic() + _TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        if memory_limit.read_footprint(pid) > size_bytes:
            return True
        time.sleep(0.05)
    return False
