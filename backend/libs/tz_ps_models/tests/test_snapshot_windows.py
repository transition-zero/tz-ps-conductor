from __future__ import annotations

import pytest
from tz_ps_models.expressions import Period
from tz_ps_models.query_body import TimeWindow
from tz_ps_models.snapshot_windows import (
    PeriodSpans,
    TimeBuckets,
    build_opening_time_window,
    build_period_spans,
    find_step_hours,
)


def test_a_period_of_sub_daily_snapshots_longer_than_a_week_opens_on_its_first_week() -> None:
    # Arrange
    labels = [f"2019-01-{day:02d}T{hour:02d}:00" for day in range(1, 32) for hour in range(24)]

    # Act
    window = build_opening_time_window(labels)

    # Assert
    assert window == TimeWindow(offset=0, limit=168)


def test_a_period_of_daily_snapshots_opens_on_all_of_them() -> None:
    # Arrange
    labels = [f"2019-{month:02d}-01" for month in range(1, 13)]

    # Act
    window = build_opening_time_window(labels)

    # Assert
    assert window == TimeWindow(offset=0, limit=12)


def test_a_period_of_no_snapshots_has_no_window() -> None:
    # Act, Assert
    assert build_opening_time_window([]) is None


def test_wider_points_name_the_first_snapshot_of_each_bucket() -> None:
    # Arrange
    labels = [f"2019-01-{day:02d}T{hour:02d}:00" for day in range(1, 4) for hour in (0, 12)]

    # Act
    window = build_opening_time_window(labels, TimeBuckets.DAILY)

    # Assert
    assert window == TimeWindow(offset=0, limit=6, bucket_starts=[0, 2, 4])


def test_a_period_is_as_long_as_its_real_time_so_a_clock_change_makes_a_day_of_23_hours() -> None:
    # Arrange
    labels = [
        "2030-03-31T00:00+00:00",
        "2030-03-31T12:00+01:00",
        "2030-04-01T00:00+01:00",
        "2030-04-01T12:00+01:00",
    ]

    # Act
    read = build_period_spans(labels, Period.DAY)

    # Assert
    assert isinstance(read, PeriodSpans)
    assert [(span.first, span.count, span.hours) for span in read.spans] == [
        (0, 2, 23.0),
        (2, 2, 24.0),
    ]


@pytest.mark.parametrize(
    ("labels", "expected"),
    [
        (["2030-01-01 00:00", "2030-01-01 03:00", "2030-01-01 06:00"], 3.0),
        (["2030-01-01 00:00", "2030-01-01 00:15"], 0.25),
        (["2030-03-31T00:00+00:00", "2030-03-31T02:00+01:00", "2030-03-31T03:00+01:00"], 1.0),
        (["2030-01-01", "2030-02-01", "2030-03-01"], None),
        (["2030-01-01T01:00+01:00", "2030-01-01T00:00+00:00"], None),
        (["2030-01-01"], None),
        (["t0", "t1"], None),
        (["2030-01-02", "2030-01-01"], None),
        ([], None),
    ],
    ids=[
        "3 hours apart",
        "15 minutes apart",
        "an hour apart in real time across a clock change",
        "not evenly apart",
        "the same instant twice",
        "one label",
        "not dates",
        "out of order",
        "no labels",
    ],
)
def test_a_timestep_lasts_the_one_step_every_date_label_is_from_the_one_before(
    labels: list[str], expected: float | None
) -> None:
    # Act
    hours = find_step_hours(labels)

    # Assert
    assert hours == expected


def test_the_last_month_a_date_can_name_is_as_long_as_its_31_days() -> None:
    # Act
    read = build_period_spans(["9999-12-01", "9999-12-31"], Period.MONTH)

    # Assert
    assert isinstance(read, PeriodSpans)
    assert [(span.first, span.count, span.hours) for span in read.spans] == [(0, 2, 744.0)]
