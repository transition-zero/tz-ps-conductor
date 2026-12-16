"""The expected answer of a value query, calculated from declared cells alone.

This module imports no planner, no SQL compiler and no production reader, so a fault in
either cannot reach an expected answer. It states the rules the language gives:

- a cell that holds no value is left out of every reduction;
- a sum over time multiplies a power by the weight of its snapshot and an energy by one;
- a mean over time divides by the weight of the snapshots whose cells it counted, never by
  how many snapshots there are;
- a count answers the weight of the cells it counted, not how many cells there are, so one
  snapshot that stands for ten hours counts ten.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from tz_ps_testing.expression_catalogue import CellReference

Grid = Sequence[Sequence[float | None]]

SUM = "sum"

MEAN = "mean"

MAX = "max"

MIN = "min"

COUNT = "count"

_POWER = 0


@dataclass(frozen=True)
class Window:
    offset: int = 0
    limit: int | None = None
    bucket_starts: tuple[int, ...] | None = None

    def build_step_range(self, count: int) -> range:
        stop = count if self.limit is None else self.offset + self.limit
        return range(self.offset, stop)

    def list_buckets(self, count: int, *, by_time: bool) -> list[range]:
        """One bucket for the whole window, or, where ``time`` is a group key, one for each
        of ``bucket_starts`` and otherwise one for each snapshot."""
        steps = self.build_step_range(count)
        if self.bucket_starts is not None:
            starts = [*self.bucket_starts, steps.stop]
            return [range(starts[at], starts[at + 1]) for at in range(len(self.bucket_starts))]
        if by_time:
            return [range(step, step + 1) for step in steps]
        return [steps]


@dataclass(frozen=True)
class Reduction:
    across_components: str = SUM
    over_time: str | None = None
    hours: int = _POWER
    """0 for a power, 1 for an energy. A case with no time axis is reduced over one step of
    weight 1, so it reaches here as an energy."""

    @property
    def reduction_over_time(self) -> str:
        if self.over_time is not None:
            return self.over_time
        return SUM if self.hours == 1 else MEAN


def calculate_scalar(
    grid: Grid, weights: Sequence[float], reduction: str, hours: int
) -> float | None:
    """A formula that states its own reduction, over the components and the time together.

    ``sum`` and ``mean`` scale a power by the weight of its snapshot; ``max`` and ``min``
    read the values as they stand; ``count`` answers the weight of the cells that carried a
    value, which is the same number a mean divides by.
    """
    held = [
        (value, weights[step])
        for row in grid
        for step, value in enumerate(row)
        if value is not None
    ]
    if not held:
        return None
    if reduction == MAX:
        return max(value for value, _ in held)
    if reduction == MIN:
        return min(value for value, _ in held)
    if reduction == COUNT:
        return math.fsum(weight for _, weight in held)
    total = math.fsum(value * (1.0 if hours == 1 else weight) for value, weight in held)
    if reduction == SUM:
        return total
    return total / math.fsum(weight for _, weight in held)


def calculate_series(
    grid: Grid,
    weights: Sequence[float],
    reduction: Reduction,
    window: Window,
    *,
    by_time: bool = False,
) -> list[float | None]:
    """One value for each bucket of ``window``, the components combined inside each
    snapshot first and the snapshots reduced after."""
    step_count = len(grid[0]) if grid else 0
    combined = {
        step: _calculate_across_components(grid, step, reduction.across_components)
        for step in window.build_step_range(step_count)
    }
    return [
        _calculate_over_time(combined, bucket, weights, reduction)
        for bucket in window.list_buckets(step_count, by_time=by_time)
    ]


def _calculate_across_components(grid: Grid, step: int, across: str) -> float | None:
    # Filtered on the bound name, not on `row[step]`: a condition on a subscript leaves the
    # value `float | None`, so every reduction below is then untyped.
    values = [value for value in (row[step] for row in grid) if value is not None]
    if not values:
        return None
    match across:
        case "sum":
            return math.fsum(values)
        case "mean":
            return math.fsum(values) / len(values)
        case "max":
            return max(values)
        case "min":
            return min(values)
    raise AssertionError(f"no reference combines components by {across!r}")


def _calculate_over_time(
    combined: Mapping[int, float | None],
    bucket: range,
    weights: Sequence[float],
    reduction: Reduction,
) -> float | None:
    held = [(step, value) for step in bucket if (value := combined.get(step)) is not None]
    if not held:
        return None
    steps = [step for step, _ in held]
    total = math.fsum(
        value * (1.0 if reduction.hours == 1 else weights[step]) for step, value in held
    )
    if reduction.reduction_over_time == SUM:
        return total
    return total / math.fsum(weights[step] for step in steps)


def build_grid(
    cell: CellReference, components: Sequence[str], step_count: int
) -> list[list[float | None]]:
    """The declared value of every cell the formula reads, a row for each component."""
    return [[cell(name, step) for step in range(step_count)] for name in components]


def build_groups(
    components: Sequence[str], labels: Mapping[str, str | None]
) -> dict[str | None, list[str]]:
    """The components of each group, in the fixture's order."""
    grouped: dict[str | None, list[str]] = {}
    for name in components:
        grouped.setdefault(labels[name], []).append(name)
    return grouped
