"""The timestep windows a solver works its measures out in, and the series of each window."""

from __future__ import annotations

from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass
from typing import Protocol

import duckdb
from tz_ps_models import TimestepWindow
from tz_ps_ports import SolveLimits

from tz_ps_solver_support._wide_frames import FrameSelection, WideFrame, read_wide_frames

RUN_VALUE_ROW_BYTES = 38.7
"""What one run value row of a measure costs while its frame is built, measured on a solved
network of 114,033,649 rows (issue 3387). ``test_measures_memory.py`` fails when it drifts."""


def calculate_measure_windows(
    limits: SolveLimits | None, timestep_count: int, rows_per_timestep: int
) -> list[TimestepWindow]:
    """``rows_per_timestep`` is at least the rows that each timestep adds to the measures."""
    length = _calculate_window_length(limits, timestep_count, rows_per_timestep)
    return [
        TimestepWindow(start, min(start + length, timestep_count))
        for start in range(0, timestep_count, length)
    ] or [TimestepWindow(0, timestep_count)]


def _calculate_window_length(
    limits: SolveLimits | None, timestep_count: int, rows_per_timestep: int
) -> int:
    budget = _find_row_budget_bytes(limits)
    if budget is None or rows_per_timestep == 0:
        return max(timestep_count, 1)
    fitting = int(budget / (RUN_VALUE_ROW_BYTES * rows_per_timestep))
    return max(1, min(timestep_count, fitting))


def _find_row_budget_bytes(limits: SolveLimits | None) -> int | None:
    """What the process may use less what its queries may use. ``None`` is no limit."""
    if limits is None:
        return None
    process_limit = limits.solve_memory_limit_bytes
    if process_limit is None:
        process_limit = limits.visible_memory_bytes
    if process_limit is None:
        return None
    return max(process_limit - limits.memory_limit_bytes, 0)


class WindowSeries(Protocol):
    """The series a solver's measures read, one timestep window at a time."""

    def iterate_frames(self, window: TimestepWindow) -> Iterator[WideFrame]:
        """Each frame holds the window's timesteps alone."""
        ...


@dataclass(frozen=True)
class HandoverSeries:
    connection: duckdb.DuckDBPyConnection
    timesteps: Sequence[str]
    is_kept: Callable[[str, str], bool]

    def iterate_frames(self, window: TimestepWindow) -> Iterator[WideFrame]:
        yield from read_wide_frames(
            self.connection, self.timesteps, FrameSelection(self.is_kept, window)
        )


@dataclass(frozen=True)
class HeldSeries:
    """Series the process already holds for the whole horizon."""

    frames: tuple[WideFrame, ...]

    def iterate_frames(self, window: TimestepWindow) -> Iterator[WideFrame]:
        for held in self.frames:
            yield WideFrame(
                held.component_type, held.attribute, held.frame.iloc[window.start : window.stop]
            )
