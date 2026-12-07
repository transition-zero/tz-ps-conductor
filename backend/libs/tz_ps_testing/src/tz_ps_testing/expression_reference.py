"""The expected answer of a value query, calculated from declared cells alone.

This module imports no planner, no SQL compiler and no production reader, so a fault in
either cannot reach an expected answer. It states the rules the language gives:

- a cell that holds no value is left out of every reduction;
- a sum over time multiplies a power by the weight of its snapshot and an energy by one;
- a mean over time divides by the weight of the snapshots whose cells it counted, never by
  how many snapshots there are.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

Grid = Sequence[Sequence[float | None]]

SUM = "sum"

MEAN = "mean"

MAX = "max"

MIN = "min"

_POWER = 0


@dataclass(frozen=True)
class Window:
    offset: int = 0
    limit: int | None = None
    bucket_starts: tuple[int, ...] | None = None

    def list_steps(self, count: int) -> range:
        stop = count if self.limit is None else self.offset + self.limit
        return range(self.offset, stop)

    def list_buckets(self, count: int, *, by_time: bool) -> list[range]:
        """One bucket for the whole window, or, where ``time`` is a group key, one for each
        of ``bucket_starts`` and otherwise one for each snapshot."""
        steps = self.list_steps(count)
        if self.bucket_starts is not None:
            starts = [*self.bucket_starts, steps.stop]
            return [range(starts[at], starts[at + 1]) for at in range(len(self.bucket_starts))]
        if by_time:
            return [range(step, step + 1) for step in steps]
        return [steps]


@dataclass(frozen=True)
class Reduction:
    """How one group's cells become its answer."""

    across_components: str = SUM
    over_time: str | None = None
    counts_hours: int | None = _POWER
    """0 for a power, 1 for an energy, None where there is no time axis."""

    @property
    def reduction_over_time(self) -> str:
        """The request's own over-time reduction, or the one the cells imply: ``sum`` for
        an energy and ``mean`` for a power. It never answers None, so it is neither a
        ``find_`` nor a ``get_``."""
        if self.over_time is not None:
            return self.over_time
        return SUM if self.counts_hours == 1 else MEAN


def calculate_scalar(
    grid: Grid, weights: Sequence[float], reduction: str, counts_hours: int
) -> float | None:
    """A formula that states its own reduction, over the components and the time together.

    ``sum`` and ``mean`` scale a power by the weight of its snapshot; ``max`` and ``min``
    read the values as they stand.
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
    scale = 1.0 if counts_hours == 1 else None
    total = math.fsum(value * (scale if scale is not None else weight) for value, weight in held)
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
    if reduction.counts_hours is None:
        return [_calculate_across_components(grid, 0, reduction.across_components)]
    combined = {
        step: _calculate_across_components(grid, step, reduction.across_components)
        for step in window.list_steps(len(grid[0]) if grid else 0)
    }
    return [
        _calculate_over_time(combined, bucket, weights, reduction)
        for bucket in window.list_buckets(len(grid[0]) if grid else 0, by_time=by_time)
    ]


def _calculate_across_components(grid: Grid, step: int, across: str) -> float | None:
    held = [row[step] for row in grid if row[step] is not None]
    values = [value for value in held if value is not None]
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
    steps = [step for step in bucket if combined.get(step) is not None]
    if not steps:
        return None
    scale = 1.0 if reduction.counts_hours == 1 else None
    total = math.fsum(
        (combined[step] or 0.0) * (scale if scale is not None else weights[step]) for step in steps
    )
    if reduction.reduction_over_time == SUM:
        return total
    return total / math.fsum(weights[step] for step in steps)


def build_grid(
    cell: object, components: Sequence[str], step_count: int
) -> list[list[float | None]]:
    """The declared value of every cell the formula reads, a row for each component."""
    read = cell
    assert callable(read)
    return [[read(name, step) for step in range(step_count)] for name in components]


def build_groups(
    components: Sequence[str], labels: Mapping[str, str | None]
) -> dict[str | None, list[str]]:
    """The components of each group, in the fixture's order."""
    grouped: dict[str | None, list[str]] = {}
    for name in components:
        grouped.setdefault(labels[name], []).append(name)
    return grouped
