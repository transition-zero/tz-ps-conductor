"""The time window a chart over a network's snapshots opens on.

A client works the same window out from the same labels, in
``frontend/src/components/chart/time.ts``, so the two must answer the same window for the
same period: a stored answer is keyed by a digest of the whole query, and a window that
differs by one snapshot answers a question nobody asks.
"""

from __future__ import annotations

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


def _parse_labels(labels: Sequence[str]) -> list[int] | None:
    """Every label's wall-clock time in milliseconds, and None unless every label is a date
    and none is earlier in real time than the one before."""
    times = _read_times(labels)
    return None if isinstance(times, UnreadableLabel) else times


def _read_times(labels: Sequence[str]) -> list[int] | UnreadableLabel:
    times: list[int] = []
    latest_instant: int | None = None
    for label in labels:
        read = _read_label(label)
        if read is None:
            return UnreadableLabel(label, is_out_of_order=False)
        wall, instant = read
        if latest_instant is not None and instant < latest_instant:
            return UnreadableLabel(label, is_out_of_order=True)
        latest_instant = instant
        times.append(wall)
    return times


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
