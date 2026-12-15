"""A warehouse write and a warehouse read each hold a few bytes for each series value.

Each call runs in a child process of its own and measures that process's RSS, because
``tracemalloc`` does not see what numpy and DuckDB hold. Two calls, on about one million
and about ten million values, give the cost of each value the larger one adds, so the fixed
cost of the process does not count.
"""

from __future__ import annotations

import shutil
import subprocess
import sys
from collections.abc import Iterator, Sequence
from contextlib import ExitStack, contextmanager
from pathlib import Path
from typing import NamedTuple

import pytest
from tz_ps_datawarehouse import WarehouseKind
from tz_ps_testing.rss_growth import (
    GrowthForEachAddedValue,
    RssGrowth,
    build_median_growth,
    calculate_growth_for_each_added_value,
    parse_rss_growth,
)

pytestmark = [pytest.mark.slow, pytest.mark.memory]

_CHILD = Path(__file__).parent / "support" / "warehouse_memory_child.py"

TIMESTEP_COUNT = 8_760
"""One year of hourly values."""

SMALL_SERIES_COUNT = 115
"""1,007,400 values."""

LARGE_SERIES_COUNT = 1_142
"""10,003,920 values."""

_MEASURED_WRITE_BYTES_FOR_EACH_ADDED_VALUE = 5.4
"""The highest of eighteen runs on Linux, three writes and three edits for each kind, which
measured 0.0 to 5.4 bytes. On one Apple Silicon Mac the median of three runs measured 9.1 and
9.2 bytes for a write and 6.7 and 8.9 for an edit, on the git and non-versioned kinds."""

_WRITE_BYTES_FOR_EACH_ADDED_VALUE = 16
"""Raise it only with a new measurement in ``_MEASURED_WRITE_BYTES_FOR_EACH_ADDED_VALUE``."""

_MEASURED_MACOS_WRITE_BYTES_FOR_EACH_ADDED_VALUE = 17.1
"""The highest of four writes on the macOS CI runner, on the git and non-versioned kinds, which
measured 15.1 to 17.1 bytes. PostgreSQL keeps the shared limit: on an Apple Silicon Mac it
measured 0.1 to 1.9 bytes for a write, an edit and a change."""

_MACOS_WRITE_BYTES_FOR_EACH_ADDED_VALUE = 20
"""Raise it only with a new measurement in ``_MEASURED_MACOS_WRITE_BYTES_FOR_EACH_ADDED_VALUE``."""

_MEASURED_READ_BYTES_FOR_EACH_ADDED_VALUE = 13.5
"""The highest of nine runs on Linux, three for each kind, which measured 9.7 to 13.5 bytes
under the 32 MB group target; no Linux run measured the 6 MB target. The model's own copy is
8 of them. Before the read placed each part of DuckDB's answer straight into an array, it
measured about 140."""

_READ_BYTES_FOR_EACH_ADDED_VALUE = 16
"""Raise it only with a new measurement in ``_MEASURED_READ_BYTES_FOR_EACH_ADDED_VALUE``."""

_MEASURED_MACOS_READ_BYTES_FOR_EACH_ADDED_VALUE = 19.2
"""The higher of two runs on one Apple Silicon Mac, one for each kind, which measured 19.2 and
19.0 bytes under the 6 MB group target."""

_MACOS_READ_BYTES_FOR_EACH_ADDED_VALUE = 24
"""Raise it only with a new measurement in ``_MEASURED_MACOS_READ_BYTES_FOR_EACH_ADDED_VALUE``."""

_MEASURED_AGGREGATES_BYTES_FOR_EACH_ADDED_VALUE = 0.6
"""The highest median of three runs for each kind on one Apple Silicon Mac, which measured
0.6 bytes for the git and non-versioned kinds and 0.2 for PostgreSQL. The read answers three
numbers for each series and no value, so its cost hardly grows with the count of values. Not
yet measured on Linux."""

_AGGREGATES_BYTES_FOR_EACH_ADDED_VALUE = 2
"""Raise it only with a new measurement in ``_MEASURED_AGGREGATES_BYTES_FOR_EACH_ADDED_VALUE``.
A Python float for each stored number would cost 32."""

_MEASURED_INPUTS_CHANGE_BYTES_FOR_EACH_ADDED_VALUE = 82.9
"""The highest of six runs on one Apple Silicon Mac, three for each of the git and
non-versioned kinds, which measured 79.4 to 82.9 bytes. A run's publish of results through
the same handover copy measured 80 bytes on the same Mac, so the cost is that copy's, not the
change's. Not yet measured on Linux."""

_INPUTS_CHANGE_BYTES_FOR_EACH_ADDED_VALUE = 100
"""Raise it only with a new measurement in
``_MEASURED_INPUTS_CHANGE_BYTES_FOR_EACH_ADDED_VALUE``."""

_MEASURED_POSTGRESQL_INPUTS_CHANGE_BYTES_FOR_EACH_ADDED_VALUE = 121.8
"""The highest of three runs on one Apple Silicon Mac, which measured 114.4 to 121.8 bytes.
Not yet measured on Linux."""

_POSTGRESQL_INPUTS_CHANGE_BYTES_FOR_EACH_ADDED_VALUE = 140
"""Raise it only with a new measurement in
``_MEASURED_POSTGRESQL_INPUTS_CHANGE_BYTES_FOR_EACH_ADDED_VALUE``."""

_MEASURED_FIXED_SOLVE_BYTES_FOR_EACH_ADDED_VALUE = 110.3
"""The higher median of three runs on one Apple Silicon Mac, for each of the git and
non-versioned kinds, which measured 108.6 and 110.3 bytes (one run 112.4). A value counted is a
set point, and the handover holds the dispatch it was taken from as well, so each counted value
copies two. Not yet measured on Linux."""

_FIXED_SOLVE_BYTES_FOR_EACH_ADDED_VALUE = 140
"""Raise it only with a new measurement in ``_MEASURED_FIXED_SOLVE_BYTES_FOR_EACH_ADDED_VALUE``."""

_MEASURED_POSTGRESQL_FIXED_SOLVE_BYTES_FOR_EACH_ADDED_VALUE = 130.5
"""The median of three runs on one Apple Silicon Mac, which measured 126.9 to 133.4 bytes. Not
yet measured on Linux."""

_POSTGRESQL_FIXED_SOLVE_BYTES_FOR_EACH_ADDED_VALUE = 160
"""Raise it only with a new measurement in
``_MEASURED_POSTGRESQL_FIXED_SOLVE_BYTES_FOR_EACH_ADDED_VALUE``."""

_MEASURED_SERIES_WRITE_BYTES_FOR_EACH_ADDED_VALUE = 84.2
"""The highest median of three runs on one Apple Silicon Mac, for a series write and a combined
write on each of the git and non-versioned kinds, which measured 83.7 to 84.2 bytes. It is the
cost of the copy from the change's parquet that an inputs change measures too; a combined write
measured no more than a series write. Not yet measured on Linux."""

_SERIES_WRITE_BYTES_FOR_EACH_ADDED_VALUE = 100
"""Raise it only with a new measurement in ``_MEASURED_SERIES_WRITE_BYTES_FOR_EACH_ADDED_VALUE``."""

_MEASURED_POSTGRESQL_SERIES_WRITE_BYTES_FOR_EACH_ADDED_VALUE = 127.7
"""The higher median of three runs on one Apple Silicon Mac, which measured 127.7 bytes for a
series write and 120.9 for a combined write. Not yet measured on Linux."""

_POSTGRESQL_SERIES_WRITE_BYTES_FOR_EACH_ADDED_VALUE = 140
"""Raise it only with a new measurement in
``_MEASURED_POSTGRESQL_SERIES_WRITE_BYTES_FOR_EACH_ADDED_VALUE``."""

_BYTES_PER_PYTHON_FLOAT = 32
"""24 for the float object and 8 for the reference to it."""

_CHILD_SECONDS = 600

_REPEATS = 3
"""Each limit holds the median of this many runs, never one: a single write on a macOS runner
measured 16.3 bytes against a limit of 16, and passed when run again."""

_KINDS = [WarehouseKind.NON_VERSIONED, WarehouseKind.GIT, WarehouseKind.POSTGRESQL]


class _Storage(NamedTuple):
    root: Path
    url: str | None


class _Storages(NamedTuple):
    kind: WarehouseKind
    pairs: tuple[tuple[_Storage, _Storage], ...]
    """A small and a large storage for each repeat, because a repeat on the same storage
    would find the network already there."""


@pytest.fixture(params=_KINDS, ids=[kind.value for kind in _KINDS])
def storages(request: pytest.FixtureRequest, tmp_path: Path) -> Iterator[_Storages]:
    """A PostgreSQL warehouse holds each network in a database of its own, as each other kind
    holds it under a root of its own."""
    kind: WarehouseKind = request.param
    roots = [(tmp_path / f"small-{run}", tmp_path / f"large-{run}") for run in range(_REPEATS)]
    with ExitStack() as cleanup:
        # pytest keeps every tmp_path until the session ends, and one test's roots hold up
        # to 2 GB, which fills a GitHub Linux runner's disk partway through the suite.
        cleanup.callback(shutil.rmtree, tmp_path, ignore_errors=True)
        if kind is not WarehouseKind.POSTGRESQL:
            yield _Storages(
                kind,
                tuple((_Storage(small, None), _Storage(large, None)) for small, large in roots),
            )
            return
        from tz_ps_testing.postgresql import create_test_database

        server = request.getfixturevalue("postgresql_server")

        def create() -> str:
            return cleanup.enter_context(contextmanager(create_test_database)(server))

        yield _Storages(
            kind,
            tuple((_Storage(small, create()), _Storage(large, create())) for small, large in roots),
        )


def _measure(storage: _Storage, kind: WarehouseKind, series_count: int, call: str) -> RssGrowth:
    url = [] if storage.url is None else [storage.url]
    finished = subprocess.run(
        [
            sys.executable,
            str(_CHILD),
            str(storage.root),
            kind.value,
            str(series_count),
            str(TIMESTEP_COUNT),
            call,
            *url,
        ],
        capture_output=True,
        text=True,
        check=False,
        timeout=_CHILD_SECONDS,
    )
    assert finished.returncode == 0, finished.stderr
    return parse_rss_growth(finished.stdout)


def _measure_the_last_call(
    storage: _Storage, kind: WarehouseKind, series_count: int, calls: Sequence[str]
) -> RssGrowth:
    """Each call runs in a child of its own, on the same storage."""
    measured = [_measure(storage, kind, series_count, call) for call in calls]
    return measured[-1]


def _measure_each_added_value(storages: _Storages, calls: Sequence[str]) -> GrowthForEachAddedValue:
    growths = []
    for small_storage, large_storage in storages.pairs:
        small = _measure_the_last_call(small_storage, storages.kind, SMALL_SERIES_COUNT, calls)
        large = _measure_the_last_call(large_storage, storages.kind, LARGE_SERIES_COUNT, calls)
        assert small.values_held == SMALL_SERIES_COUNT * TIMESTEP_COUNT
        assert large.values_held == LARGE_SERIES_COUNT * TIMESTEP_COUNT
        growths.append(calculate_growth_for_each_added_value(calls[-1], small, large))
    return build_median_growth(growths)


def test_each_value_a_write_adds_holds_a_few_bytes(storages: _Storages) -> None:
    # Act
    growth = _measure_each_added_value(storages, ["add"])

    # Assert
    assert growth.bytes <= _write_limit(storages.kind), growth.description


def test_each_value_a_read_adds_holds_a_few_bytes(storages: _Storages) -> None:
    # Act
    growth = _measure_each_added_value(storages, ["add", "get_version"])

    # Assert
    assert growth.bytes <= _read_limit(), growth.description


def test_the_aggregates_read_holds_no_more_for_each_value(storages: _Storages) -> None:
    """It answers one number for each series, so a value may cost it nothing at all."""
    # Act
    growth = _measure_each_added_value(storages, ["add", "series_aggregates"])

    # Assert
    assert growth.bytes <= _AGGREGATES_BYTES_FOR_EACH_ADDED_VALUE, growth.description


def test_each_value_an_edit_adds_holds_a_few_bytes(storages: _Storages) -> None:
    # Act
    growth = _measure_each_added_value(storages, ["add", "update"])

    # Assert
    assert growth.bytes <= _write_limit(storages.kind), growth.description


def test_each_value_a_change_of_components_adds_holds_a_few_bytes(storages: _Storages) -> None:
    # Act
    growth = _measure_each_added_value(storages, ["add", "change"])

    # Assert
    assert growth.bytes <= _write_limit(storages.kind), growth.description


def test_each_value_a_change_of_inputs_adds_holds_a_few_bytes(storages: _Storages) -> None:
    """Sized as a fix of the optimal dispatch's publish, which writes a series for each
    component over the network."""
    # Act
    growth = _measure_each_added_value(storages, ["add", "write_inputs_handover", "inputs_change"])

    # Assert
    assert growth.bytes <= _inputs_change_limit(storages.kind), growth.description


def test_each_value_a_fixed_solve_adds_holds_a_few_bytes(storages: _Storages) -> None:
    """Sized as the publish of an optimise that fixed its optimal dispatch: its dispatch and a
    set point taken from it for each generator, beside its results in one version."""
    # Act
    growth = _measure_each_added_value(
        storages, ["add", "write_fixed_solve_handover", "fixed_solve"]
    )

    # Assert
    assert growth.bytes <= _fixed_solve_limit(storages.kind), growth.description


def test_each_value_a_series_write_adds_holds_a_few_bytes(storages: _Storages) -> None:
    """A new series for each generator."""
    # Act
    growth = _measure_each_added_value(storages, ["add", "write_series_parquet", "series_write"])

    # Assert
    assert growth.bytes <= _series_write_limit(storages.kind), growth.description


def test_each_value_a_combined_write_adds_holds_a_few_bytes(storages: _Storages) -> None:
    """A rename and a new component, with a new series for each generator, as one version."""
    # Act
    growth = _measure_each_added_value(storages, ["add", "write_series_parquet", "combined_write"])

    # Assert
    assert growth.bytes <= _series_write_limit(storages.kind), growth.description


def _write_limit(kind: WarehouseKind) -> int:
    if sys.platform == "darwin" and kind is not WarehouseKind.POSTGRESQL:
        return _MACOS_WRITE_BYTES_FOR_EACH_ADDED_VALUE
    return _WRITE_BYTES_FOR_EACH_ADDED_VALUE


def _inputs_change_limit(kind: WarehouseKind) -> int:
    if kind is WarehouseKind.POSTGRESQL:
        return _POSTGRESQL_INPUTS_CHANGE_BYTES_FOR_EACH_ADDED_VALUE
    return _INPUTS_CHANGE_BYTES_FOR_EACH_ADDED_VALUE


def _fixed_solve_limit(kind: WarehouseKind) -> int:
    if kind is WarehouseKind.POSTGRESQL:
        return _POSTGRESQL_FIXED_SOLVE_BYTES_FOR_EACH_ADDED_VALUE
    return _FIXED_SOLVE_BYTES_FOR_EACH_ADDED_VALUE


def _series_write_limit(kind: WarehouseKind) -> int:
    if kind is WarehouseKind.POSTGRESQL:
        return _POSTGRESQL_SERIES_WRITE_BYTES_FOR_EACH_ADDED_VALUE
    return _SERIES_WRITE_BYTES_FOR_EACH_ADDED_VALUE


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
            _MEASURED_MACOS_WRITE_BYTES_FOR_EACH_ADDED_VALUE,
            _MACOS_WRITE_BYTES_FOR_EACH_ADDED_VALUE,
        ),
        (
            _MEASURED_MACOS_READ_BYTES_FOR_EACH_ADDED_VALUE,
            _MACOS_READ_BYTES_FOR_EACH_ADDED_VALUE,
        ),
        (
            _MEASURED_AGGREGATES_BYTES_FOR_EACH_ADDED_VALUE,
            _AGGREGATES_BYTES_FOR_EACH_ADDED_VALUE,
        ),
        (
            _MEASURED_INPUTS_CHANGE_BYTES_FOR_EACH_ADDED_VALUE,
            _INPUTS_CHANGE_BYTES_FOR_EACH_ADDED_VALUE,
        ),
        (
            _MEASURED_POSTGRESQL_INPUTS_CHANGE_BYTES_FOR_EACH_ADDED_VALUE,
            _POSTGRESQL_INPUTS_CHANGE_BYTES_FOR_EACH_ADDED_VALUE,
        ),
        (
            _MEASURED_FIXED_SOLVE_BYTES_FOR_EACH_ADDED_VALUE,
            _FIXED_SOLVE_BYTES_FOR_EACH_ADDED_VALUE,
        ),
        (
            _MEASURED_POSTGRESQL_FIXED_SOLVE_BYTES_FOR_EACH_ADDED_VALUE,
            _POSTGRESQL_FIXED_SOLVE_BYTES_FOR_EACH_ADDED_VALUE,
        ),
        (
            _MEASURED_SERIES_WRITE_BYTES_FOR_EACH_ADDED_VALUE,
            _SERIES_WRITE_BYTES_FOR_EACH_ADDED_VALUE,
        ),
        (
            _MEASURED_POSTGRESQL_SERIES_WRITE_BYTES_FOR_EACH_ADDED_VALUE,
            _POSTGRESQL_SERIES_WRITE_BYTES_FOR_EACH_ADDED_VALUE,
        ),
    ],
    ids=[
        "write",
        "read",
        "macos-write",
        "macos-read",
        "aggregates",
        "inputs-change",
        "postgresql-inputs-change",
        "fixed-solve",
        "postgresql-fixed-solve",
        "series-write",
        "postgresql-series-write",
    ],
)
def test_one_more_python_float_for_each_value_would_fail(measured: float, limit: int) -> None:
    assert measured + _BYTES_PER_PYTHON_FLOAT > limit
