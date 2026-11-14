"""The instant a run must have ended at or before to be past its age."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from tz_ps_datawarehouse.adapters.outbound._workflow_run_statements import build_expiry_cutoff
from tz_ps_models import RunRetention

_A_DAY = RunRetention(kept_for=timedelta(days=1), keeps_earlier_runs=True)

# 2026-03-08 02:00 is when New York springs forward, so the wall-clock day before noon
# that day is 23 hours, not 24.
_SPRING_FORWARD = ZoneInfo("America/New_York")


def test_a_cutoff_in_utc_is_the_retention_before_it() -> None:
    now = datetime(2026, 3, 8, 16, tzinfo=UTC)

    assert build_expiry_cutoff(now, _A_DAY) == datetime(2026, 3, 7, 16, tzinfo=UTC)


def test_a_cutoff_takes_the_retention_off_the_instant_not_off_the_clock() -> None:
    now = datetime(2026, 3, 8, 12, tzinfo=_SPRING_FORWARD)

    assert build_expiry_cutoff(now, _A_DAY) == datetime(2026, 3, 7, 16, tzinfo=UTC)
