"""The pair of timestep indexes a series read keeps."""

from __future__ import annotations

import pytest
from tz_ps_models import WHOLE_AXIS, InvalidTimestepWindowError, SeriesSelection, TimestepWindow


def test_the_whole_axis_keeps_every_timestep() -> None:
    assert WHOLE_AXIS.is_whole_axis
    assert (WHOLE_AXIS.start, WHOLE_AXIS.stop) == (0, None)


def test_a_window_with_a_stop_is_not_the_whole_axis() -> None:
    assert not TimestepWindow(0, 1).is_whole_axis


def test_a_window_that_starts_past_the_first_timestep_is_not_the_whole_axis() -> None:
    assert not TimestepWindow(1).is_whole_axis


@pytest.mark.parametrize(
    ("start", "stop"),
    [(-1, None), (-1, 3), (5, 2), (0, -1)],
    ids=["negative start", "negative start with a stop", "stop below start", "negative stop"],
)
def test_a_window_a_caller_has_not_resolved_is_refused(start: int, stop: int | None) -> None:
    with pytest.raises(InvalidTimestepWindowError):
        TimestepWindow(start, stop).validate_bounds()


@pytest.mark.parametrize(
    ("start", "stop"),
    [(0, None), (0, 0), (2, 2), (0, 8_760), (8_760, None)],
    ids=["whole axis", "empty at the start", "empty past the start", "a year", "past the end"],
)
def test_a_resolved_window_is_kept(start: int, stop: int | None) -> None:
    TimestepWindow(start, stop).validate_bounds()


def test_a_selection_refuses_a_window_its_caller_has_not_resolved() -> None:
    with pytest.raises(InvalidTimestepWindowError):
        SeriesSelection(start=-1)


def test_a_selection_of_no_window_keeps_the_whole_axis() -> None:
    assert SeriesSelection().window == WHOLE_AXIS
