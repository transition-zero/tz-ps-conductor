"""How the PostgreSQL staging write cuts a parquet's series into batches.

One statement builds a list of every value of every series it groups, and that list does
not spill, so the whole parquet in one statement passes the memory limit. The write stages
a batch at a time instead. ``test_warehouse_memory.py`` holds the cost of the whole write.
"""

from __future__ import annotations

import pytest
from tz_ps_datawarehouse.adapters.outbound.postgresql._crossings import (
    STAGED_VALUE_BATCH,
    build_staged_batches,
)
from tz_ps_models import SeriesIdentity

_A_YEAR_OF_HOURS = 8_760


def _build_identity(position: int) -> SeriesIdentity:
    return SeriesIdentity("Generator", f"gen_{position}", "p")


def _build_lengths(count: int, length: int) -> dict[SeriesIdentity, int]:
    return {_build_identity(position): length for position in range(count)}


def test_no_series_gives_no_batch() -> None:
    assert build_staged_batches({}) == []


def test_series_within_the_budget_go_in_one_batch() -> None:
    lengths = _build_lengths(10, _A_YEAR_OF_HOURS)

    assert len(build_staged_batches(lengths)) == 1


def test_no_batch_holds_more_than_the_budget_of_values() -> None:
    lengths = _build_lengths(1_000, STAGED_VALUE_BATCH // 100)

    batches = build_staged_batches(lengths)

    assert all(
        sum(lengths[identity] for identity in batch) <= STAGED_VALUE_BATCH for batch in batches
    )


def test_every_series_reaches_exactly_one_batch() -> None:
    lengths = _build_lengths(1_000, STAGED_VALUE_BATCH // 100)

    batches = build_staged_batches(lengths)

    staged = [identity for batch in batches for identity in batch]
    assert sorted(staged) == sorted(lengths)
    assert len(staged) == len(lengths)


def test_a_series_longer_than_the_budget_takes_a_batch_of_its_own() -> None:
    """A series is the smallest thing one statement can stage, because the list is grouped
    by series, so a batch of one is the floor rather than a refusal."""
    lengths = {
        _build_identity(0): STAGED_VALUE_BATCH * 2,
        _build_identity(1): _A_YEAR_OF_HOURS,
    }

    batches = build_staged_batches(lengths)

    assert batches == [(_build_identity(0),), (_build_identity(1),)]


@pytest.mark.parametrize("count", [2, 3, 7])
def test_the_budget_decides_how_many_batches_a_write_takes(count: int) -> None:
    lengths = _build_lengths(count, STAGED_VALUE_BATCH)

    assert len(build_staged_batches(lengths)) == count
