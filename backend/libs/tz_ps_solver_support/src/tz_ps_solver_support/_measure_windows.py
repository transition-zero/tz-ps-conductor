"""The timestep windows a solver works its measures out in, and the series of each window."""

from __future__ import annotations

import math
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass
from typing import Protocol

import duckdb
from tz_ps_models import TimestepWindow
from tz_ps_ports import SolveLimits

from tz_ps_solver_support._wide_frames import (
    FramePlan,
    WideFrame,
    read_frame_plan,
    read_planned_frames,
)

RUN_VALUE_ROW_BYTES = 38.7
"""What one run value row of a measure costs while its frame is built, measured on a solved
network of 114,033,649 rows (issue 3387). It holds while each text column of a row is
categorical, so a component's name costs once and not once for each row.
``test_measures_memory.py`` fails when it drifts."""

SERIES_VALUE_BYTES = 48.8
"""What one value of a series a measure reads costs while the window holds it. PyPSA's
load-weighted price alone, which writes no row for a timestep, measured 48.8 and 47.8 bytes
on 7.0 and 14.0 million values on one Apple Silicon Mac."""


@dataclass(frozen=True)
class TimestepFootprint:
    """What the measures hold for each timestep of a window."""

    run_value_rows: int
    """At least the rows that each timestep adds to the measures."""
    series_values: int
    """The values of each timestep that the measures read."""

    def calculate_bytes(self) -> float:
        return self.run_value_rows * RUN_VALUE_ROW_BYTES + self.series_values * SERIES_VALUE_BYTES


def build_measure_windows(
    limits: SolveLimits | None, timestep_count: int, footprint: TimestepFootprint
) -> list[TimestepWindow]:
    length = _calculate_window_length(limits, timestep_count, footprint.calculate_bytes())
    return [
        TimestepWindow(start, min(start + length, timestep_count))
        for start in range(0, timestep_count, length)
    ] or [TimestepWindow(0, timestep_count)]


def _calculate_window_length(
    limits: SolveLimits | None, timestep_count: int, timestep_bytes: float
) -> int:
    if timestep_bytes == 0:
        return max(timestep_count, 1)
    fitting = _calculate_budget_bytes(limits) / timestep_bytes
    return max(1, int(min(timestep_count, fitting)))


def _calculate_budget_bytes(limits: SolveLimits | None) -> float:
    """What the process may use less what its one connection's queries may use, and
    infinity with no limit."""
    if limits is None:
        return math.inf
    process_limit = limits.solve_memory_limit_bytes
    if process_limit is None:
        process_limit = limits.visible_memory_bytes
    if process_limit is None:
        return math.inf
    return max(process_limit - limits.memory_limit_bytes, 0)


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


def read_handover_series(
    connection: duckdb.DuckDBPyConnection,
    timesteps: Sequence[str],
    is_kept: Callable[[str, str], bool],
) -> HandoverSeries:
    """The series groups, their names and their checks are read once, for every window."""
    return HandoverSeries(connection, read_frame_plan(connection, timesteps, is_kept))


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
