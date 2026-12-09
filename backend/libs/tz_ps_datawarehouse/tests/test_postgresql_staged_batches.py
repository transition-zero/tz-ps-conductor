from __future__ import annotations

import pytest
from tz_ps_datawarehouse.adapters.outbound.postgresql._crossings import (
    build_staged_batches,
    calculate_staged_batch_values,
)
from tz_ps_datawarehouse.duckdb_limits import DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES
from tz_ps_models import SeriesIdentity

GIB = 1024**3
MIB = 1024**2

_THE_LARGEST_MEASURED_WRITE = 1_142 * 8_760
"""``LARGE_SERIES_COUNT`` times ``TIMESTEP_COUNT`` of ``test_warehouse_memory.py``."""

_A_BUDGET = 1_000


def _build_identity(position: int) -> SeriesIdentity:
    return SeriesIdentity("Generator", f"gen_{position}", "p")


def _build_lengths(count: int, length: int) -> dict[SeriesIdentity, int]:
    return {_build_identity(position): length for position in range(count)}


def test_no_series_gives_no_batch() -> None:
    assert build_staged_batches({}, _A_BUDGET) == []


def test_series_within_the_budget_go_in_one_batch() -> None:
    lengths = _build_lengths(10, 100)

    assert len(build_staged_batches(lengths, _A_BUDGET)) == 1


def test_no_batch_holds_more_than_the_budget_of_values() -> None:
    lengths = _build_lengths(1_000, 100)

    batches = build_staged_batches(lengths, _A_BUDGET)

    assert all(sum(lengths[identity] for identity in batch) <= _A_BUDGET for batch in batches)


def test_every_series_reaches_exactly_one_batch() -> None:
    lengths = _build_lengths(1_000, 100)

    staged = [identity for batch in build_staged_batches(lengths, _A_BUDGET) for identity in batch]

    assert sorted(staged) == sorted(lengths)
    assert len(staged) == len(lengths)


def test_a_series_longer_than_the_budget_takes_a_batch_of_its_own() -> None:
    """A series is the smallest thing one statement can stage, because the list is grouped
    by series, so a batch of one is the floor rather than a refusal."""
    lengths = {_build_identity(0): _A_BUDGET * 2, _build_identity(1): 10}

    batches = build_staged_batches(lengths, _A_BUDGET)

    assert batches == [(_build_identity(0),), (_build_identity(1),)]


@pytest.mark.parametrize("count", [2, 3, 7])
def test_the_budget_decides_how_many_batches_a_write_takes(count: int) -> None:
    lengths = _build_lengths(count, _A_BUDGET)

    assert len(build_staged_batches(lengths, _A_BUDGET)) == count


@pytest.mark.parametrize(
    ("memory_limit_bytes", "batch_values"),
    [
        pytest.param(GIB, 4_194_304, id="1 GiB"),
        pytest.param(256 * MIB, 1_048_576, id="256 MiB"),
        pytest.param(4 * GIB, 16_777_216, id="4 GiB"),
    ],
)
def test_the_budget_follows_the_memory_limit(memory_limit_bytes: int, batch_values: int) -> None:
    """Each of these three finished when it was measured; the constant's docstring says so.

    A limit lowered on a small machine must make this write slower, never a failure.
    """
    assert calculate_staged_batch_values(memory_limit_bytes) == batch_values


def test_a_limit_below_one_value_still_affords_one() -> None:
    """A batch of no series would stage nothing and loop for ever."""
    assert calculate_staged_batch_values(1) == 1


def test_the_largest_measured_write_crosses_a_batch_edge_on_the_default_limit() -> None:
    """The guard on ``test_warehouse_memory.py``: the write it measures must cross a batch
    edge, or no test would run the staging statement more than once."""
    lengths = _build_lengths(1_142, 8_760)
    batch_values = calculate_staged_batch_values(DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES)

    assert batch_values < _THE_LARGEST_MEASURED_WRITE
    assert len(build_staged_batches(lengths, batch_values)) == 3
