"""Child process that holds a storage root's lock until its stdin closes.

Run: python root_lock_child.py <root>

The child prints ``held``, or ``refused`` when the root is in use.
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
    print("held", flush=True)
    sys.stdin.read()
    lock.stop()


if __name__ == "__main__":
    main()
