from __future__ import annotations

from pathlib import Path

import pandas as pd
import pytest
from tz_ps_models import TimestepWindow
from tz_ps_ports import SolveLimits
from tz_ps_solver_support import (
    HeldSeries,
    TimestepFootprint,
    WideFrame,
    build_measure_windows,
    process_memory,
)

_QUERY_LIMIT_BYTES = 1000

_HELD_BYTES = 5000

_TEN_ROWS = TimestepFootprint(run_value_rows=10, series_values=0)


@pytest.fixture(autouse=True)
def _held_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    _set_held_bytes(monkeypatch, _HELD_BYTES)


def _set_held_bytes(monkeypatch: pytest.MonkeyPatch, held_bytes: int) -> None:
    monkeypatch.setattr(process_memory, "read_held_memory_bytes", lambda: held_bytes)


def _build_limits(process_limit_bytes: int | None, visible_bytes: int | None = None) -> SolveLimits:
    return SolveLimits(_QUERY_LIMIT_BYTES, Path("spill"), process_limit_bytes, visible_bytes)


def _calculate_process_limit(timesteps_in_a_window: int, footprint: TimestepFootprint) -> int:
    window_bytes = int(timesteps_in_a_window * footprint.calculate_bytes())
    return _QUERY_LIMIT_BYTES + _HELD_BYTES + window_bytes + 1


def test_a_window_holds_the_timesteps_whose_rows_fit_what_the_queries_leave() -> None:
    limits = _build_limits(_calculate_process_limit(4, _TEN_ROWS))

    windows = build_measure_windows(limits, 10, _TEN_ROWS)

    assert windows == [TimestepWindow(0, 4), TimestepWindow(4, 8), TimestepWindow(8, 10)]


def test_a_window_holds_the_timesteps_whose_series_values_fit_what_the_queries_leave() -> None:
    footprint = TimestepFootprint(run_value_rows=0, series_values=10)
    limits = _build_limits(_calculate_process_limit(4, footprint))

    windows = build_measure_windows(limits, 10, footprint)

    assert windows == [TimestepWindow(0, 4), TimestepWindow(4, 8), TimestepWindow(8, 10)]


def test_a_window_holds_only_the_timesteps_that_fit_what_the_process_does_not_already_hold(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    limits = _build_limits(_calculate_process_limit(4, _TEN_ROWS))
    _set_held_bytes(monkeypatch, _HELD_BYTES + int(2 * _TEN_ROWS.calculate_bytes()))

    windows = build_measure_windows(limits, 4, _TEN_ROWS)

    assert windows == [TimestepWindow(0, 2), TimestepWindow(2, 4)]


def test_with_no_process_limit_the_visible_memory_bounds_the_window() -> None:
    limits = _build_limits(None, _calculate_process_limit(5, _TEN_ROWS))

    windows = build_measure_windows(limits, 10, _TEN_ROWS)

    assert windows == [TimestepWindow(0, 5), TimestepWindow(5, 10)]


def test_with_no_limits_one_window_holds_the_whole_horizon() -> None:
    assert build_measure_windows(None, 10, _TEN_ROWS) == [TimestepWindow(0, 10)]


def test_a_limit_too_small_for_one_timestep_still_takes_one_timestep_at_a_time() -> None:
    limits = _build_limits(_QUERY_LIMIT_BYTES + _HELD_BYTES)

    windows = build_measure_windows(limits, 3, _TEN_ROWS)

    assert windows == [TimestepWindow(0, 1), TimestepWindow(1, 2), TimestepWindow(2, 3)]


def test_measures_that_hold_nothing_for_a_timestep_take_one_window() -> None:
    limits = _build_limits(_QUERY_LIMIT_BYTES)

    assert build_measure_windows(limits, 3, TimestepFootprint(0, 0)) == [TimestepWindow(0, 3)]


def test_a_network_with_no_timestep_takes_one_empty_window() -> None:
    limits = _build_limits(_calculate_process_limit(4, _TEN_ROWS))

    assert build_measure_windows(limits, 0, _TEN_ROWS) == [TimestepWindow(0, 0)]


def test_a_held_series_answers_the_window_s_rows_of_each_frame() -> None:
    frame = pd.DataFrame({"gen": [1.0, 2.0, 3.0]}, index=["h0", "h1", "h2"])
    series = HeldSeries((WideFrame("Generator", "p", frame),))

    found = next(series.iterate_frames(TimestepWindow(1, 3))).frame

    assert found.to_dict() == {"gen": {"h1": 2.0, "h2": 3.0}}


def test_a_held_series_counts_the_columns_of_every_frame() -> None:
    frame = pd.DataFrame({"gas": [1.0], "wind": [2.0]}, index=["h0"])
    series = HeldSeries(
        (WideFrame("Generator", "p", frame), WideFrame("Load", "p", frame[["gas"]]))
    )

    assert series.column_count == 3
