from __future__ import annotations

from collections.abc import Callable

from tz_ps_models import ObjectKey
from tz_ps_ports import ObjectStore


def build_held_memory_recorder(
    store: ObjectStore, key: ObjectKey, is_written: list[bool]
) -> Callable[[], int]:
    """Answers a reader for ``SolveLimits`` that appends whether ``key`` is written each
    time a measure window's budget reads what the process holds, and answers that it holds
    nothing."""

    def read_held_memory_bytes() -> int:
        is_written.append(store.exists(key))
        return 0

    return read_held_memory_bytes
