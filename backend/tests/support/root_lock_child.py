"""Child process that holds a storage root's lock until its stdin closes.

Run: python root_lock_child.py <old|new> <root>

``old`` holds only ``composer.lock``, as a backend from before the rename does. ``new``
takes ``RootLock``. The child prints ``held``, or ``refused`` when the root is in use.
"""

from __future__ import annotations

import sys
from pathlib import Path

from tz_ps_conductor.errors import StorageRootInUseError
from tz_ps_conductor.root_lock import RootLock

if sys.platform == "win32":
    import msvcrt

    def _lock(fileno: int) -> None:
        msvcrt.locking(fileno, msvcrt.LK_NBLCK, 1)

else:
    import fcntl

    def _lock(fileno: int) -> None:
        fcntl.flock(fileno, fcntl.LOCK_EX | fcntl.LOCK_NB)


def _hold_the_old_lock(state_path: Path) -> None:
    state_path.mkdir(parents=True, exist_ok=True)
    lock_file = (state_path / "composer.lock").open("a+b")
    lock_file.seek(0)
    try:
        _lock(lock_file.fileno())
    except (BlockingIOError, PermissionError):
        print("refused", flush=True)
        return
    print("held", flush=True)
    sys.stdin.read()


def _hold_the_new_lock(root: Path) -> None:
    try:
        lock = RootLock(root, root / "state")
    except StorageRootInUseError:
        print("refused", flush=True)
        return
    print("held", flush=True)
    sys.stdin.read()
    lock.stop()


def main() -> None:
    kind, root = sys.argv[1], Path(sys.argv[2])
    if kind == "old":
        _hold_the_old_lock(root / "state")
    else:
        _hold_the_new_lock(root)


if __name__ == "__main__":
    main()
