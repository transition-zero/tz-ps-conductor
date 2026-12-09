from __future__ import annotations

import sys
from pathlib import Path
from typing import BinaryIO

from tz_ps_conductor.errors import StorageRootInUseError

LOCK_FILENAME = "conductor.lock"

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
    it however the process ends, a crash included. A pid file would outlive a crash."""

    def __init__(self, root: Path, state_path: Path) -> None:
        state_path.mkdir(parents=True, exist_ok=True)
        self._file = _open_locked(root, state_path / LOCK_FILENAME)

    def stop(self) -> None:
        self._file.close()


def _open_locked(root: Path, path: Path) -> BinaryIO:
    lock_file = path.open("a+b")
    try:
        # msvcrt locks from the file position, so every process must lock byte 0.
        lock_file.seek(0)
        _lock(lock_file.fileno())
    except (BlockingIOError, PermissionError) as exc:
        lock_file.close()
        raise StorageRootInUseError(root) from exc
    except BaseException:
        lock_file.close()
        raise
    return lock_file
