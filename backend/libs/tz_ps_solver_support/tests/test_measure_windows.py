from __future__ import annotations

from pathlib import Path

import pandas as pd
from tz_ps_models import TimestepWindow
from tz_ps_ports import SolveLimits
from tz_ps_solver_support import (
    RUN_VALUE_ROW_BYTES,
    HeldSeries,
    WideFrame,
    calculate_measure_windows,
)

_QUERY_LIMIT_BYTES = 1000


def _limits(process_limit_bytes: int | None, visible_bytes: int | None = None) -> SolveLimits:
    return SolveLimits(_QUERY_LIMIT_BYTES, Path("spill"), process_limit_bytes, visible_bytes)


def _calculate_process_limit(timesteps_in_a_window: int, rows_per_timestep: int) -> int:
    rows = timesteps_in_a_window * rows_per_timestep
    return _QUERY_LIMIT_BYTES + int(rows * RUN_VALUE_ROW_BYTES) + 1


def test_a_window_holds_the_timesteps_whose_rows_fit_what_the_queries_leave() -> None:
    limits = _limits(_calculate_process_limit(timesteps_in_a_window=4, rows_per_timestep=10))

    windows = calculate_measure_windows(limits, timestep_count=10, rows_per_timestep=10)

    assert windows == [TimestepWindow(0, 4), TimestepWindow(4, 8), TimestepWindow(8, 10)]


def test_with_no_process_limit_the_visible_memory_bounds_the_window() -> None:
    limits = _limits(None, _calculate_process_limit(timesteps_in_a_window=5, rows_per_timestep=2))

    windows = calculate_measure_windows(limits, timestep_count=10, rows_per_timestep=2)

    assert windows == [TimestepWindow(0, 5), TimestepWindow(5, 10)]


def test_with_no_limits_one_window_holds_the_whole_horizon() -> None:
    assert calculate_measure_windows(None, timestep_count=10, rows_per_timestep=99) == [
        TimestepWindow(0, 10)
    ]


def test_a_limit_too_small_for_one_timestep_still_takes_one_timestep_at_a_time() -> None:
    limits = _limits(_QUERY_LIMIT_BYTES)

    windows = calculate_measure_windows(limits, timestep_count=3, rows_per_timestep=10)

    assert windows == [TimestepWindow(0, 1), TimestepWindow(1, 2), TimestepWindow(2, 3)]


def test_measures_with_no_row_over_time_take_one_window() -> None:
    limits = _limits(_QUERY_LIMIT_BYTES)

    assert calculate_measure_windows(limits, timestep_count=3, rows_per_timestep=0) == [
        TimestepWindow(0, 3)
    ]


def test_a_held_series_answers_the_window_s_rows_of_each_frame() -> None:
    frame = pd.DataFrame({"gen": [1.0, 2.0, 3.0]}, index=["h0", "h1", "h2"])
    series = HeldSeries((WideFrame("Generator", "p", frame),))

    found = next(series.iterate_frames(TimestepWindow(1, 3))).frame

    assert found.to_dict() == {"gen": {"h1": 2.0, "h2": 3.0}}
