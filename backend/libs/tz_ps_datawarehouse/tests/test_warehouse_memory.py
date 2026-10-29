"""A warehouse write and a warehouse read each hold a few bytes for each series value.

Each call runs in a child process of its own and measures that process's RSS, because
``tracemalloc`` does not see what numpy and DuckDB hold. Two calls, on about one million
and about ten million values, give the cost of each value the larger one adds, so the fixed
cost of the process does not count.
"""

from __future__ import annotations

import subprocess
import sys
from collections.abc import Sequence
from pathlib import Path

import pytest
from tz_ps_datawarehouse import WarehouseKind
from tz_ps_testing.rss_growth import (
    GrowthForEachAddedValue,
    RssGrowth,
    calculate_growth_for_each_added_value,
    parse_rss_growth,
)

pytestmark = pytest.mark.slow

_CHILD = Path(__file__).parent / "support" / "warehouse_memory_child.py"

TIMESTEP_COUNT = 8_760
"""One year of hourly values."""

SMALL_SERIES_COUNT = 115
"""1,007,400 values."""

LARGE_SERIES_COUNT = 1_142
"""10,003,920 values."""

_MEASURED_WRITE_BYTES_FOR_EACH_ADDED_VALUE = 4.3
"""The highest of six runs on Linux, three for each kind, which measured 2.5 to 4.3 bytes."""

_WRITE_BYTES_FOR_EACH_ADDED_VALUE = 16
"""Raise it only with a new measurement in ``_MEASURED_WRITE_BYTES_FOR_EACH_ADDED_VALUE``."""

_MEASURED_READ_BYTES_FOR_EACH_ADDED_VALUE = 12.3
"""The highest of six runs on Linux, three for each kind, which measured 11.7 to 12.3 bytes.
The model's own copy is 8 of them. Before the read placed each part of DuckDB's answer
straight into an array, it measured about 140."""

_READ_BYTES_FOR_EACH_ADDED_VALUE = 16
"""Raise it only with a new measurement in ``_MEASURED_READ_BYTES_FOR_EACH_ADDED_VALUE``."""

_MEASURED_MACOS_READ_BYTES_FOR_EACH_ADDED_VALUE = 18.8
"""The higher of two runs on one Apple Silicon Mac, one for each kind, which measured 18.5 and
18.8 bytes."""

_MACOS_READ_BYTES_FOR_EACH_ADDED_VALUE = 24
"""Raise it only with a new measurement in ``_MEASURED_MACOS_READ_BYTES_FOR_EACH_ADDED_VALUE``."""

_BYTES_PER_PYTHON_FLOAT = 32
"""24 for the float object and 8 for the reference to it."""

_CHILD_SECONDS = 600


def _measure(root: Path, kind: WarehouseKind, series_count: int, call: str) -> RssGrowth:
    finished = subprocess.run(
        [
            sys.executable,
            str(_CHILD),
            str(root),
            kind.value,
            str(series_count),
            str(TIMESTEP_COUNT),
            call,
        ],
        capture_output=True,
        text=True,
        check=False,
        timeout=_CHILD_SECONDS,
    )
    assert finished.returncode == 0, finished.stderr
    return parse_rss_growth(finished.stdout)


def _measure_the_last_call(
    root: Path, kind: WarehouseKind, series_count: int, calls: Sequence[str]
) -> RssGrowth:
    """Each call runs in a child of its own, on the same root."""
    measured = [_measure(root, kind, series_count, call) for call in calls]
    return measured[-1]


def _measure_each_added_value(
    root: Path, kind: WarehouseKind, calls: Sequence[str]
) -> GrowthForEachAddedValue:
    small = _measure_the_last_call(root / "small", kind, SMALL_SERIES_COUNT, calls)
    large = _measure_the_last_call(root / "large", kind, LARGE_SERIES_COUNT, calls)
    assert small.values_held == SMALL_SERIES_COUNT * TIMESTEP_COUNT
    assert large.values_held == LARGE_SERIES_COUNT * TIMESTEP_COUNT
    return calculate_growth_for_each_added_value(calls[-1], small, large)


@pytest.mark.parametrize("kind", [WarehouseKind.NON_VERSIONED, WarehouseKind.GIT])
def test_each_value_a_write_adds_holds_a_few_bytes(tmp_path: Path, kind: WarehouseKind) -> None:
    # Act
    growth = _measure_each_added_value(tmp_path, kind, ["add"])

    # Assert
    assert growth.bytes <= _WRITE_BYTES_FOR_EACH_ADDED_VALUE, growth.description


@pytest.mark.parametrize("kind", [WarehouseKind.NON_VERSIONED, WarehouseKind.GIT])
def test_each_value_a_read_adds_holds_a_few_bytes(tmp_path: Path, kind: WarehouseKind) -> None:
    # Act
    growth = _measure_each_added_value(tmp_path, kind, ["add", "get_version"])

    # Assert
    assert growth.bytes <= _read_limit(), growth.description


def _read_limit() -> int:
    if sys.platform == "darwin":
        return _MACOS_READ_BYTES_FOR_EACH_ADDED_VALUE
    return _READ_BYTES_FOR_EACH_ADDED_VALUE


@pytest.mark.parametrize(
    ("measured", "limit"),
    [
        (_MEASURED_WRITE_BYTES_FOR_EACH_ADDED_VALUE, _WRITE_BYTES_FOR_EACH_ADDED_VALUE),
        (_MEASURED_READ_BYTES_FOR_EACH_ADDED_VALUE, _READ_BYTES_FOR_EACH_ADDED_VALUE),
        (
            _MEASURED_MACOS_READ_BYTES_FOR_EACH_ADDED_VALUE,
            _MACOS_READ_BYTES_FOR_EACH_ADDED_VALUE,
        ),
    ],
    ids=["write", "read", "macos-read"],
)
def test_one_more_python_float_for_each_value_would_fail(measured: float, limit: int) -> None:
    assert measured + _BYTES_PER_PYTHON_FLOAT > limit
