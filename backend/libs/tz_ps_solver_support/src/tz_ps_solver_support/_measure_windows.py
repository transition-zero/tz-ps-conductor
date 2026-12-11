from __future__ import annotations

import math
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass
from typing import Protocol

import duckdb
from tz_ps_models import TimestepWindow
from tz_ps_ports import SolveLimits

from tz_ps_solver_support import process_memory
from tz_ps_solver_support._wide_frames import (
    FramePlan,
    WideFrame,
    create_frame_plan,
    read_planned_frames,
)

RUN_VALUE_ROW_BYTES = 200.0
"""What one run value row of the largest single measure adds to the footprint, with what the
window's earlier measures and DuckDB's reads leave in the process. Every PyPSA measure at
once measured 175 bytes on one Apple Silicon Mac, so the measures fit their budget without
DuckDB's share. It holds while each text column of a row is categorical. Calliope uses it
unmeasured."""

SERIES_VALUE_BYTES = 48.8
"""What one value of a series a measure reads costs while the window holds it, measured on
PyPSA's load-weighted price alone, which writes no row for a timestep. Calliope uses it
unmeasured."""


@dataclass(frozen=True)
class TimestepFootprint:
    """What the measures hold for each timestep of a window."""

    run_value_rows: int
    """At least the rows that the largest single measure adds for each timestep, because a
    window works its measures out one at a time."""
    series_values: int
    """The values of each timestep that the measures read."""

    def calculate_bytes(self) -> float:
        return self.run_value_rows * RUN_VALUE_ROW_BYTES + self.series_values * SERIES_VALUE_BYTES


def build_measure_windows(
    limits: SolveLimits | None, timestep_count: int, footprint: TimestepFootprint
) -> list[TimestepWindow]:
    budget_bytes = _read_budget_bytes(limits)
    length = _calculate_window_length(budget_bytes, timestep_count, footprint.calculate_bytes())
    return [
        TimestepWindow(start, min(start + length, timestep_count))
        for start in range(0, timestep_count, length)
    ] or [TimestepWindow(0, timestep_count)]


def _read_budget_bytes(limits: SolveLimits | None) -> float:
    """What the process may use less what its one connection's queries may use and less
    what it already holds, and infinity with no limit."""
    if limits is None:
        return math.inf
    process_limit = limits.solve_memory_limit_bytes
    if process_limit is None:
        process_limit = limits.visible_memory_bytes
    if process_limit is None:
        return math.inf
    return max(
        process_limit - limits.memory_limit_bytes - process_memory.read_held_memory_bytes(), 0
    )


def _calculate_window_length(
    budget_bytes: float, timestep_count: int, timestep_bytes: float
) -> int:
    if timestep_bytes == 0:
        return max(timestep_count, 1)
    fitting = budget_bytes / timestep_bytes
    return max(1, int(min(timestep_count, fitting)))


class WindowSeries(Protocol):
    """The series a solver's measures read, one timestep window at a time."""

    @property
    def column_count(self) -> int:
        """The columns of every frame, so the values of each timestep a window holds."""
        ...

    def iterate_frames(self, window: TimestepWindow) -> Iterator[WideFrame]:
        """Each frame holds the window's timesteps alone."""
        ...


@dataclass(frozen=True)
class HandoverSeries:
    connection: duckdb.DuckDBPyConnection
    plan: FramePlan

    @property
    def column_count(self) -> int:
        return self.plan.column_count

    def iterate_frames(self, window: TimestepWindow) -> Iterator[WideFrame]:
        yield from read_planned_frames(self.connection, self.plan, window)


def open_handover_series(
    connection: duckdb.DuckDBPyConnection,
    timesteps: Sequence[str],
    is_kept: Callable[[str, str], bool],
) -> HandoverSeries:
    """The series groups, their names and their checks are read once, for every window."""
    return HandoverSeries(connection, create_frame_plan(connection, timesteps, is_kept))


@dataclass(frozen=True)
class HeldSeries:
    """Series the process already holds for the whole horizon."""

    frames: tuple[WideFrame, ...]

    @property
    def column_count(self) -> int:
        return sum(held.frame.shape[1] for held in self.frames)

    def iterate_frames(self, window: TimestepWindow) -> Iterator[WideFrame]:
        for held in self.frames:
            yield WideFrame(
                held.component_type, held.attribute, held.frame.iloc[window.start : window.stop]
            )
