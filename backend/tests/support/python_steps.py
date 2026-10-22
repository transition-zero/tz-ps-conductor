from __future__ import annotations

import sys
from collections.abc import Iterator
from contextlib import contextmanager
from types import FrameType
from typing import Any


@contextmanager
def count_python_steps() -> Iterator[list[int]]:
    """Each call and each line a Python frame runs, so that each pass of a loop counts."""
    counted = [0]

    def count(frame: FrameType, event: str, argument: Any) -> Any:
        counted[0] += 1
        return count

    previous = sys.gettrace()
    sys.settrace(count)
    try:
        yield counted
    finally:
        sys.settrace(previous)
