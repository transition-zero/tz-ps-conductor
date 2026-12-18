from __future__ import annotations

import contextlib
import sys
import time
from pathlib import Path
from typing import BinaryIO

from tz_ps_conductor.errors import StorageRootInUseError

LOCK_FILENAME = "conductor.lock"

# Windows releases the lock of a process that ended some time after it ends, so a start
# right after a crash waits this long before it reads the root as held. flock's lock goes
# with the process.
_RELEASE_SECONDS = 5.0 if sys.platform == "win32" else 0.0
_RETRY_SECONDS = 0.05

if sys.platform == "win32":
    import msvcrt

    def _lock(fileno: int) -> None:
        msvcrt.locking(fileno, msvcrt.LK_NBLCK, 1)

else:
    import fcntl

    def _lock(fileno: int) -> None:
        fcntl.flock(fileno, fcntl.LOCK_EX | fcntl.LOCK_NB)


class RootLock:
    """Held by an OS lock on an open file, never by the file existing, so the OS releases
    it however the process ends, a crash included. A pid file would outlive a crash.

    The file's text is the executor id its holder wrote. ``stop`` empties it, so a new
    holder reads an id only when the holder before it ended without its stop."""

    def __init__(self, root: Path, state_path: Path) -> None:
        state_path.mkdir(parents=True, exist_ok=True)
        self._file = _open_locked(root, state_path / LOCK_FILENAME)
        self._unstopped_executor_id = _read_executor_id(self._file)
        self._has_written = False

    def find_unstopped_executor_id(self) -> str | None:
        return self._unstopped_executor_id

    def write_executor_id(self, executor_id: str) -> None:
        self._has_written = True
        self._file.truncate(0)
        self._file.write(executor_id.encode())
        self._file.flush()

    def stop(self) -> None:
        # Only its own id: a holder that wrote none, such as ``seed``, leaves the id of an
        # earlier holder for the next server to read.
        if self._has_written and not self._file.closed:
            with contextlib.suppress(OSError):
                self._file.truncate(0)
        self._file.close()


def _read_executor_id(lock_file: BinaryIO) -> str | None:
    lock_file.seek(0)
    return lock_file.read().decode(errors="replace").strip() or None


def _open_locked(root: Path, path: Path) -> BinaryIO:
    lock_file = path.open("a+b")
    try:
        _lock_once_released(lock_file)
    except (BlockingIOError, PermissionError) as exc:
        lock_file.close()
        raise StorageRootInUseError(root) from exc
    except BaseException:
        lock_file.close()
        raise
    return lock_file


def _lock_once_released(lock_file: BinaryIO) -> None:
    deadline = time.monotonic() + _RELEASE_SECONDS
    while True:
        # msvcrt locks from the file position, so every process must lock byte 0.
        lock_file.seek(0)
        try:
            _lock(lock_file.fileno())
        except (BlockingIOError, PermissionError):
            if time.monotonic() >= deadline:
                raise
            time.sleep(_RETRY_SECONDS)
        else:
            return
