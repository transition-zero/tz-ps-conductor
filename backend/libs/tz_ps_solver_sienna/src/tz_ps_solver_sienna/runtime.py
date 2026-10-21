from __future__ import annotations

from typing import Final

MINIMUM_SOLVE_MEMORY_LIMIT_BYTES: Final = 3 * 1024**3
"""3 GiB. The runtime inherits the solve process's limit, and on macOS it did not start with
its sysimage at 2 GiB, started at 2.5 GiB, and without the sysimage hung at 2 GiB."""
