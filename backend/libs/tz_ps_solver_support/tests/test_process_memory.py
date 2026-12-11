from __future__ import annotations

import mmap
import os
import subprocess
import sys
import time

import pytest
from tz_ps_solver_support.process_memory import read_footprint, read_held_memory_bytes

_TIMEOUT_SECONDS = 60.0
_SMALL_LIMIT_BYTES = 256 * 1024**2


@pytest.mark.skipif(sys.platform == "win32", reason="an anonymous map is not private commit")
def test_the_held_memory_counts_memory_written() -> None:
    # Arrange
    before = read_held_memory_bytes()
    # A map, so its pages go back to the system on close and no later test reuses them.
    region = mmap.mmap(-1, _SMALL_LIMIT_BYTES, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS)

    # Act
    for offset in range(0, _SMALL_LIMIT_BYTES, mmap.PAGESIZE):
        region[offset] = 1
    after_writing = read_held_memory_bytes()

    # Assert
    assert after_writing - before >= _SMALL_LIMIT_BYTES * 7 // 8
    region.close()


@pytest.mark.skipif(sys.platform == "win32", reason="Windows has no footprint ceiling")
def test_the_footprint_counts_memory_written_and_not_memory_reserved() -> None:
    # Arrange
    before = read_footprint(os.getpid())

    # Act
    reserved = mmap.mmap(-1, 4 * _SMALL_LIMIT_BYTES, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS)
    after_reserving = read_footprint(os.getpid())
    written = b"\x01" * _SMALL_LIMIT_BYTES
    after_writing = read_footprint(os.getpid())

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
        if read_footprint(pid) > size_bytes:
            return True
        time.sleep(0.05)
    return False
