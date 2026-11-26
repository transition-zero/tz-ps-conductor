"""The resolution of a time axis: an ISO 8601 duration of days, hours, minutes and seconds.

A calendar duration (years, months, weeks) is not fixed and is never a resolution."""

from __future__ import annotations

import re
from collections.abc import Sequence
from datetime import datetime, timedelta

_FIXED_DURATION = re.compile(
    r"P(?!$)(?:(?P<days>\d+)D)?"
    r"(?:T(?=\d)(?:(?P<hours>\d+)H)?(?:(?P<minutes>\d+)M)?(?:(?P<seconds>\d+(?:\.\d+)?)S)?)?",
    re.ASCII,
)


def parse_fixed_duration(text: str) -> timedelta | None:
    """``None`` for anything but a positive fixed duration, a zero or negative one included."""
    matched = _FIXED_DURATION.fullmatch(text)
    if matched is None:
        return None
    try:
        duration = timedelta(
            days=int(matched["days"] or 0),
            hours=int(matched["hours"] or 0),
            minutes=int(matched["minutes"] or 0),
            seconds=float(matched["seconds"] or 0),
        )
    except (OverflowError, ValueError):
        # Past timedelta's range, or past int's 4300-digit limit.
        return None
    return duration if duration > timedelta(0) else None


def serialize_duration(duration: timedelta) -> str:
    days = duration.days
    hours, remainder = divmod(duration.seconds, 3600)
    minutes, seconds = divmod(remainder, 60)
    clock = (
        (f"{hours}H" if hours else "")
        + (f"{minutes}M" if minutes else "")
        + (_serialize_seconds(seconds, duration.microseconds))
    )
    return "P" + (f"{days}D" if days else "") + (f"T{clock}" if clock else "")


def _serialize_seconds(seconds: int, microseconds: int) -> str:
    if not seconds and not microseconds:
        return ""
    if not microseconds:
        return f"{seconds}S"
    return f"{seconds}.{microseconds:06d}".rstrip("0") + "S"


def parse_timestamp(label: str) -> datetime | None:
    try:
        return datetime.fromisoformat(label)
    except ValueError:
        return None


def find_resolution(timesteps: Sequence[str]) -> str | None:
    """The first gap, when every label is a timestamp and the first two ascend."""
    if len(timesteps) < 2:
        return None
    stamps = [parse_timestamp(label) for label in timesteps]
    first, second = stamps[0], stamps[1]
    if first is None or second is None or any(stamp is None for stamp in stamps):
        return None
    try:
        gap = second - first
    except TypeError:
        # One label names its offset from UTC and the other does not.
        return None
    return serialize_duration(gap) if gap > timedelta(0) else None
