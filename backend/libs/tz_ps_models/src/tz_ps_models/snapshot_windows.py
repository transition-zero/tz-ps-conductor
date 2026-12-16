"""The time window a chart over a network's snapshots opens on.

A client works the same window out from the same labels, in
``frontend/src/components/chart/time.ts``, so the two must answer the same window for the
same period: a stored answer is keyed by a digest of the whole query, and a window that
differs by one snapshot answers a question nobody asks.
"""

from __future__ import annotations

import calendar
import itertools
import re
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from enum import StrEnum
from typing import Final

from tz_ps_models.expressions import Period
from tz_ps_models.query_body import TimeWindow

_LABEL: Final = re.compile(
    r"^(\d{4})-(\d{2})-(\d{2})"
    r"(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?)?"
    r"(?:Z|([+-])(\d{2}):?(\d{2}))?$"
)
_DAY_MILLISECONDS: Final = 86_400_000
_FEWEST_SNAPSHOTS_IN_A_WINDOW: Final = 6
"""Below this the first week is too short to open on, so the chart opens on the period."""

_EPOCH: Final = date(1970, 1, 1)


class TimeBuckets(StrEnum):
    """How wide one plotted point is. ``PER_SNAPSHOT`` is one point for each snapshot."""

    PER_SNAPSHOT = "per-snapshot"
    DAILY = "daily"
    WEEKLY = "weekly"
    MONTHLY = "monthly"


def build_opening_time_window(
    labels: Sequence[str], buckets: TimeBuckets = TimeBuckets.PER_SNAPSHOT
) -> TimeWindow | None:
    """The window a chart over ``labels`` asks for before anybody zooms it, and None for a
    period of no snapshots.

    A chart of one point for each snapshot opens on the first week, when the snapshots are
    under a day apart and the period runs longer than a week, and on the whole period
    otherwise. A chart of wider buckets opens on the whole period, and names the first
    snapshot of each bucket.
    """
    if not labels:
        return None
    times = _parse_labels(labels)
    first_week = _find_first_week(times) if buckets is TimeBuckets.PER_SNAPSHOT else None
    offset, limit = first_week if first_week is not None else (0, len(labels))
    starts = None if buckets is TimeBuckets.PER_SNAPSHOT else _list_bucket_starts(times, buckets)
    return TimeWindow(offset=offset, limit=limit, bucket_starts=starts)


def _find_first_week(times: Sequence[int] | None) -> tuple[int, int] | None:
    if times is None:
        return None
    first = times[0]
    if len(times) > 1 and times[1] - first >= _DAY_MILLISECONDS:
        return None
    week_ends = first + 7 * _DAY_MILLISECONDS
    length = next((index for index, time in enumerate(times) if time >= week_ends), -1)
    return (0, length) if length >= _FEWEST_SNAPSHOTS_IN_A_WINDOW else None


def _list_bucket_starts(times: Sequence[int] | None, buckets: TimeBuckets) -> list[int] | None:
    if times is None:
        return None
    first_day = times[0] // _DAY_MILLISECONDS
    starts: list[int] = []
    previous: int | None = None
    for index, time in enumerate(times):
        key = _build_bucket_key(time, buckets, first_day)
        if key != previous:
            starts.append(index)
        previous = key
    return starts


def _build_bucket_key(time: int, buckets: TimeBuckets, first_day: int) -> int:
    day = time // _DAY_MILLISECONDS
    if buckets is TimeBuckets.DAILY:
        return day
    if buckets is TimeBuckets.WEEKLY:
        # Weeks run seven days from the period's first day, not from a Monday.
        return (day - first_day) // 7
    moment = date.fromordinal(_EPOCH.toordinal() + day)
    return moment.year * 12 + moment.month


@dataclass(frozen=True)
class UnreadableLabel:
    label: str
    is_out_of_order: bool
    """True for a date earlier in real time than the label before it, and False for a
    label that is not a date."""


_BUCKETS_BY_PERIOD: Final = {Period.DAY: TimeBuckets.DAILY, Period.MONTH: TimeBuckets.MONTHLY}


def build_period_keys(labels: Sequence[str], period: Period) -> list[int] | UnreadableLabel:
    """A key for each label, the same for two labels in one ``period`` of the wall clock, as
    a chart buckets them; or the first label no period can be read from."""
    times = _read_times(labels)
    if isinstance(times, UnreadableLabel):
        return times
    return [_build_bucket_key(time, _BUCKETS_BY_PERIOD[period], 0) for time in times]


@dataclass(frozen=True)
class PeriodSpan:
    first: int
    count: int
    hours: float
    """The period's length in real time, so a day of a clock change is 23 or 25."""


@dataclass(frozen=True)
class PeriodSpans:
    spans: tuple[PeriodSpan, ...]
    starts_part_way: bool
    """True where a timestep one step before the first would fall in the first period.
    Labels do not say how long a timestep lasts, so this alone does not say the period is
    cut: a day that stands for a month starts part-way too."""
    ends_part_way: bool
    """The same for a timestep one step after the last, in the last period."""


def build_period_spans(
    labels: Sequence[str], period: Period, *, lone_step_hours: float = 0.0
) -> PeriodSpans | UnreadableLabel:
    """``lone_step_hours`` is how long a label that stands alone lasts, since one label
    gives no step to its neighbour."""
    moments = _read_moments(labels)
    if isinstance(moments, UnreadableLabel):
        return moments
    buckets = _BUCKETS_BY_PERIOD[period]
    groups: list[list[int]] = []
    previous: int | None = None
    for position, (wall, _) in enumerate(moments):
        key = _build_bucket_key(wall, buckets, 0)
        if key != previous:
            groups.append([])
        groups[-1].append(position)
        previous = key
    spans = tuple(
        PeriodSpan(group[0], len(group), _calculate_period_hours(moments, groups, index, period))
        for index, group in enumerate(groups)
    )
    return PeriodSpans(
        spans,
        _is_part_way(moments, period, lone_step_hours, at_end=False),
        _is_part_way(moments, period, lone_step_hours, at_end=True),
    )


def find_step_hours(labels: Sequence[str]) -> float | None:
    """How long one timestep lasts, where every label is a date and each is as far in real
    time from the one before. None otherwise: two labels a month apart do not say how long
    either lasts."""
    moments = _read_moments(labels)
    if isinstance(moments, UnreadableLabel):
        return None
    steps = {later - earlier for (_, earlier), (_, later) in itertools.pairwise(moments)}
    if len(steps) != 1 or min(steps) <= 0:
        return None
    return min(steps) / 3_600_000


def _calculate_period_hours(
    moments: Sequence[tuple[int, int]], groups: Sequence[Sequence[int]], index: int, period: Period
) -> float:
    """The offset at the period's end is that of the next period's first label, and of this
    period's last label where it is the last."""
    first = moments[groups[index][0]]
    closing = moments[groups[index + 1][0] if index + 1 < len(groups) else groups[index][-1]]
    start, end = _build_period_bounds(first[0], period)
    starts_at = start - (first[0] - first[1])
    ends_at = end - (closing[0] - closing[1])
    return (ends_at - starts_at) / 3_600_000


def _is_part_way(
    moments: Sequence[tuple[int, int]], period: Period, lone_step_hours: float, *, at_end: bool
) -> bool:
    lone = len(moments) < 2
    if at_end:
        wall = moments[-1][0]
        step = lone_step_hours * 3_600_000 if lone else moments[-1][1] - moments[-2][1]
        return wall + step < _build_period_bounds(wall, period)[1]
    wall = moments[0][0]
    if lone:
        return wall > _build_period_bounds(wall, period)[0]
    beyond = wall - (moments[1][1] - moments[0][1])
    return beyond >= _build_period_bounds(wall, period)[0]


def _build_period_bounds(wall: int, period: Period) -> tuple[int, int]:
    """The wall-clock start of the period that holds ``wall``, and of the one after it."""
    day = wall // _DAY_MILLISECONDS
    if period is Period.DAY:
        return day * _DAY_MILLISECONDS, (day + 1) * _DAY_MILLISECONDS
    moment = date.fromordinal(_EPOCH.toordinal() + day)
    start = date(moment.year, moment.month, 1).toordinal() - _EPOCH.toordinal()
    # Counted in days, because the month after December 9999 starts on no ``date``.
    end = start + calendar.monthrange(moment.year, moment.month)[1]
    return start * _DAY_MILLISECONDS, end * _DAY_MILLISECONDS


def _parse_labels(labels: Sequence[str]) -> list[int] | None:
    """Every label's wall-clock time in milliseconds, and None unless every label is a date
    and none is earlier in real time than the one before."""
    times = _read_times(labels)
    return None if isinstance(times, UnreadableLabel) else times


def _read_times(labels: Sequence[str]) -> list[int] | UnreadableLabel:
    moments = _read_moments(labels)
    if isinstance(moments, UnreadableLabel):
        return moments
    return [wall for wall, _ in moments]


def _read_moments(labels: Sequence[str]) -> list[tuple[int, int]] | UnreadableLabel:
    """Each label's wall-clock time and real instant, or the first label that is not a date
    or is earlier in real time than the one before."""
    moments: list[tuple[int, int]] = []
    latest_instant: int | None = None
    for label in labels:
        read = _read_label(label)
        if read is None:
            return UnreadableLabel(label, is_out_of_order=False)
        wall, instant = read
        if latest_instant is not None and instant < latest_instant:
            return UnreadableLabel(label, is_out_of_order=True)
        latest_instant = instant
        moments.append((wall, instant))
    return moments


def _read_label(label: str) -> tuple[int, int] | None:
    """The label's wall-clock time and its real instant, both in milliseconds, and None for
    a label that is not a date. The wall clock is read as UTC whatever offset the label
    carries, so a clock change cannot make a 23-hour day."""
    match = _LABEL.match(label)
    if match is None:
        return None
    wall = _calculate_wall_milliseconds(match)
    if wall is None:
        return None
    return wall, wall - _calculate_offset_milliseconds(match)


def _calculate_wall_milliseconds(match: re.Match[str]) -> int | None:
    year, month, day, hour, minute, second = (
        int(part or 0) for part in match.group(1, 2, 3, 4, 5, 6)
    )
    if hour > 23 or minute > 59 or second > 59:
        return None
    try:
        days = date(year, month, day).toordinal() - _EPOCH.toordinal()
    except ValueError:
        return None
    milliseconds = int((match.group(7) or "0").ljust(3, "0"))
    return (((days * 24 + hour) * 60 + minute) * 60 + second) * 1000 + milliseconds


def _calculate_offset_milliseconds(match: re.Match[str]) -> int:
    sign, hours, minutes = match.group(8, 9, 10)
    if sign is None:
        return 0
    offset = (int(hours) * 60 + int(minutes)) * 60_000
    return offset if sign == "+" else -offset
