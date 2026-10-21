"""A warehouse write holds a few bytes for each series value it adds.

Each write runs in a child process of its own and measures that process's RSS, because
``tracemalloc`` does not see what numpy and DuckDB hold. Two writes, of about one million
and about ten million values, give the cost of each value the larger one adds, so the fixed
cost of the process does not count.
"""

from __future__ import annotations

import json
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

import pytest
from tz_ps_datawarehouse import WarehouseKind

pytestmark = pytest.mark.slow

_CHILD = Path(__file__).parent / "support" / "write_memory_child.py"

TIMESTEP_COUNT = 8_760
"""One year of hourly values."""

SMALL_SERIES_COUNT = 115
"""1,007,400 values."""

LARGE_SERIES_COUNT = 1_142
"""10,003,920 values."""

_MEASURED_BYTES_FOR_EACH_ADDED_VALUE = 4.3
"""The highest of six runs on Linux, three for each kind, which measured 2.5 to 4.3 bytes.
Before the write gave DuckDB the model's own arrays, it measured about 950."""

_BYTES_FOR_EACH_ADDED_VALUE = 16
"""Raise it only with a new measurement in ``_MEASURED_BYTES_FOR_EACH_ADDED_VALUE``."""

_BYTES_PER_PYTHON_FLOAT = 32
"""24 for the float object and 8 for the reference to it."""

_CHILD_SECONDS = 600


@dataclass(frozen=True)
class _MeasuredWrite:
    rss_growth: int
    values_held: int


def _measure_the_write(root: Path, kind: WarehouseKind, series_count: int) -> _MeasuredWrite:
    finished = subprocess.run(
        [
            sys.executable,
            str(_CHILD),
            str(root),
            kind.value,
            str(series_count),
            str(TIMESTEP_COUNT),
        ],
        capture_output=True,
        text=True,
        check=False,
        timeout=_CHILD_SECONDS,
    )
    assert finished.returncode == 0, finished.stderr
    measured = json.loads(finished.stdout.splitlines()[-1])
    return _MeasuredWrite(measured["rss_peak"] - measured["rss_before"], measured["values_held"])


@pytest.mark.parametrize("kind", [WarehouseKind.NON_VERSIONED, WarehouseKind.GIT])
def test_each_value_a_write_adds_holds_a_few_bytes(tmp_path: Path, kind: WarehouseKind) -> None:
    # Act
    small = _measure_the_write(tmp_path / "small", kind, SMALL_SERIES_COUNT)
    large = _measure_the_write(tmp_path / "large", kind, LARGE_SERIES_COUNT)

    # Assert
    assert small.values_held == SMALL_SERIES_COUNT * TIMESTEP_COUNT
    assert large.values_held == LARGE_SERIES_COUNT * TIMESTEP_COUNT
    added = large.values_held - small.values_held
    per_value = (large.rss_growth - small.rss_growth) / added
    assert per_value <= _BYTES_FOR_EACH_ADDED_VALUE, (
        f"a write of {small.values_held} values grew the RSS by {small.rss_growth} bytes and "
        f"one of {large.values_held} by {large.rss_growth}: {per_value:.1f} bytes for each "
        f"added value"
    )


def test_one_more_python_float_for_each_value_would_fail() -> None:
    assert _MEASURED_BYTES_FOR_EACH_ADDED_VALUE + _BYTES_PER_PYTHON_FLOAT > (
        _BYTES_FOR_EACH_ADDED_VALUE
    )
