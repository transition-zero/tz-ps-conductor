"""Child process that holds a storage root's lock until its stdin closes.

Run: python root_lock_child.py <root> [<executor id> ...]

The child prints ``held``, or ``refused`` when the root is in use. It writes each executor
id into the lock, in order, before it prints.
"""

from __future__ import annotations

import sys
from pathlib import Path

from tz_ps_conductor.errors import StorageRootInUseError
from tz_ps_conductor.root_lock import RootLock


def main() -> None:
    root = Path(sys.argv[1])
    try:
        lock = RootLock(root, root / "state")
    except StorageRootInUseError:
        print("refused", flush=True)
        return
    for executor_id in sys.argv[2:]:
        lock.write_executor_id(executor_id)
    print("held", flush=True)
    sys.stdin.read()
    lock.stop()


if __name__ == "__main__":
    main()
