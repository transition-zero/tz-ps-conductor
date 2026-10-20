from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime

from tz_ps_models.time_axis import parse_fixed_duration, parse_timestamp

from tz_ps_composer.errors import TimeAxisRefusedError


def validate_time_axis(labels: Sequence[str], resolution: str) -> None:
    """The rules a time axis given a resolution follows. An irregular gap is not one of
    them, because only a solve or a write needs a regular axis."""
    if parse_fixed_duration(resolution) is None:
        raise TimeAxisRefusedError(
            "resolution",
            resolution,
            f"the resolution {resolution!r} is not a positive fixed duration of days, hours, "
            "minutes and seconds, such as 'PT1H'",
        )
    previous: tuple[str, datetime] | None = None
    for label in labels:
        stamp = parse_timestamp(label)
        if stamp is None:
            raise TimeAxisRefusedError(
                "timesteps",
                label,
                f"the snapshot {label!r} is not a timestamp, and a time axis with a resolution "
                "needs a timestamp for every snapshot",
            )
        if previous is not None and not _is_after(stamp, previous[1]):
            raise TimeAxisRefusedError(
                "timesteps",
                label,
                f"the snapshot {label!r} does not come after {previous[0]!r}, and the "
                "snapshots of a time axis with a resolution must ascend",
            )
        previous = (label, stamp)


def _is_after(stamp: datetime, earlier: datetime) -> bool:
    try:
        return stamp > earlier
    except TypeError:
        # One snapshot names its offset from UTC and the other does not.
        return False
