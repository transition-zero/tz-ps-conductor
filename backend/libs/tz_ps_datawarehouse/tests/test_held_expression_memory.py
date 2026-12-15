"""A formula over the series of a network held in memory holds a few bytes for each value.

Each answer runs in a child process of its own and measures that process's RSS, because
``tracemalloc`` does not see what numpy and DuckDB hold. Two answers, on about two million
and about twenty million values, give the cost of each value the larger one adds, so the
fixed cost of the process does not count.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest
from tz_ps_testing.rss_growth import (
    GrowthForEachAddedValue,
    RssGrowth,
    build_median_growth,
    calculate_growth_for_each_added_value,
    parse_rss_growth,
)

pytestmark = [pytest.mark.slow, pytest.mark.memory]

_CHILD = Path(__file__).parent / "support" / "held_expression_memory_child.py"

TIMESTEP_COUNT = 8_760
"""One year of hourly values."""

SMALL_GENERATOR_COUNT = 115
"""Two series each, 2,014,800 values."""

LARGE_GENERATOR_COUNT = 1_142
"""Two series each, 20,007,840 values."""

_MEASURED_BYTES_FOR_EACH_ADDED_VALUE = 80.8
"""The highest of three runs on one Apple Silicon Mac, which measured 79.9 to 80.8 bytes.
Three text labels for each value, as Python objects, measured 263.6 to 279.8. Not yet
measured on Linux."""

_BYTES_FOR_EACH_ADDED_VALUE = 104
"""Raise it only with a new measurement in ``_MEASURED_BYTES_FOR_EACH_ADDED_VALUE``."""

_BYTES_PER_PYTHON_FLOAT = 32
"""24 for the float object and 8 for the reference to it."""

_CHILD_SECONDS = 600

_REPEATS = 3


def _measure(spilling: Path, generator_count: int) -> RssGrowth:
    finished = subprocess.run(
        [sys.executable, str(_CHILD), str(spilling), str(generator_count), str(TIMESTEP_COUNT)],
        capture_output=True,
        text=True,
        check=False,
        timeout=_CHILD_SECONDS,
    )
    assert finished.returncode == 0, finished.stderr
    return parse_rss_growth(finished.stdout)


def _measure_each_added_value(spilling: Path) -> GrowthForEachAddedValue:
    growths = []
    for _ in range(_REPEATS):
        small = _measure(spilling, SMALL_GENERATOR_COUNT)
        large = _measure(spilling, LARGE_GENERATOR_COUNT)
        growths.append(calculate_growth_for_each_added_value("a held formula", small, large))
    return build_median_growth(growths)


def test_each_value_a_held_formula_reads_holds_a_few_bytes(tmp_path: Path) -> None:
    # Act
    growth = _measure_each_added_value(tmp_path)

    # Assert
    assert growth.bytes <= _BYTES_FOR_EACH_ADDED_VALUE, growth.description


def test_one_more_python_float_for_each_value_would_fail() -> None:
    assert (
        _MEASURED_BYTES_FOR_EACH_ADDED_VALUE + _BYTES_PER_PYTHON_FLOAT > _BYTES_FOR_EACH_ADDED_VALUE
    )
