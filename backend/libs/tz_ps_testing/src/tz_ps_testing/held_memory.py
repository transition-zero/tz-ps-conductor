from __future__ import annotations

import pytest
from tz_ps_models import ObjectKey
from tz_ps_ports import ObjectStore
from tz_ps_solver_support import process_memory


def set_held_memory_recorder(
    monkeypatch: pytest.MonkeyPatch, store: ObjectStore, key: ObjectKey, is_written: list[bool]
) -> None:
    """Each time a measure window's budget reads what the process holds, appends whether
    ``key`` is written by then, and answers that the process holds nothing."""

    def read_held_memory_bytes() -> int:
        is_written.append(store.exists(key))
        return 0

    monkeypatch.setattr(process_memory, "read_held_memory_bytes", read_held_memory_bytes)
