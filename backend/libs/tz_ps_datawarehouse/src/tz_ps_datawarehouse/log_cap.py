from __future__ import annotations

from dataclasses import dataclass

DEFAULT_LOG_HEAD_LINES = 1_000
DEFAULT_LOG_TAIL_LINES = 9_000


@dataclass(frozen=True)
class LogCap:
    """How many of an attempt's lines the run store keeps: the first ``head_lines`` and
    the last ``tail_lines``, so the error a failed solve ends on survives a long log."""

    head_lines: int = DEFAULT_LOG_HEAD_LINES
    tail_lines: int = DEFAULT_LOG_TAIL_LINES
