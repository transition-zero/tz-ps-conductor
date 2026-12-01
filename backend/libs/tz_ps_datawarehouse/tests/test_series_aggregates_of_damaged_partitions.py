"""The aggregate read refuses a damaged partition, as a read of the same values does.

``NetworkWarehouse.read_series_aggregates`` promises that each aggregate covers the
series' whole length, so a partition holding fewer rows than the document says, or
holding an index twice, has no aggregate to answer.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import duckdb
import pytest
from tz_ps_datawarehouse.adapters.outbound._series_arrays import MisindexedSeriesError
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    IncompleteSeriesError,
    StoredSeries,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._series_aggregates import (
    list_partition_pairs_still_to_read,
    read_selected_aggregates,
    write_stored_aggregates,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_models import SeriesAggregate, SeriesIdentity

_ROWS = "component_type, component_name, attribute, timestep_index, value"


def _write_partition(location: Path, rows: list[tuple[int, str]]) -> None:
    location.mkdir(parents=True, exist_ok=True)
    values = ", ".join(
        f"('Load', 'north', 'p_set', {index}, {value}::DOUBLE)" for index, value in rows
    )
    connection = duckdb.connect()
    connection.execute(f"CREATE TABLE s AS SELECT * FROM (VALUES {values}) AS t({_ROWS})")
    connection.execute(f"COPY s TO '{(location / 'part.parquet').as_posix()}' (FORMAT parquet)")
    connection.close()


def _build_selected(length: int) -> dict[str, Any]:
    return {
        "parameters": [
            {
                "component_type": "Load",
                "component_name": "north",
                "attribute": "p_set",
                "form": "parquet",
                "length": length,
            }
        ]
    }


def _read(
    tmp_path: Path, rows: list[tuple[int, str]], length: int
) -> dict[SeriesIdentity, dict[SeriesAggregate, float | None]]:
    _write_partition(tmp_path / "series", rows)
    stored = StoredSeries(tmp_path / "series", DuckdbLimits.build_default(tmp_path))
    return read_selected_aggregates(
        _build_selected(length), stored, [SeriesAggregate.MEAN], stored.limits
    )


def test_a_sound_partition_answers_its_mean(tmp_path: Path) -> None:
    # Act
    found = _read(tmp_path, [(0, "1.0"), (1, "3.0")], 2)

    # Assert
    assert [number[SeriesAggregate.MEAN] for number in found.values()] == [2.0]


@pytest.mark.parametrize(
    "rows",
    [
        [(0, "1.0"), (0, "3.0")],
        [(0, "1.0"), (2, "3.0")],
        [(-1, "1.0"), (1, "3.0")],
    ],
    ids=["a repeated index", "a gap", "an index below zero"],
)
def test_a_misindexed_partition_is_refused(tmp_path: Path, rows: list[tuple[int, str]]) -> None:
    with pytest.raises(MisindexedSeriesError, match="north"):
        _read(tmp_path, rows, len(rows))


def test_a_partition_shorter_than_the_document_says_is_refused(tmp_path: Path) -> None:
    with pytest.raises(IncompleteSeriesError, match="north"):
        _read(tmp_path, [(0, "1.0"), (1, "3.0")], 3)


def test_a_partition_whose_values_are_all_null_is_refused(tmp_path: Path) -> None:
    with pytest.raises(IncompleteSeriesError, match="north"):
        _read(tmp_path, [(0, "NULL"), (1, "NULL")], 2)


class TestAVersionThatStoredItsAggregates:
    """A write stores each aggregate beside the partitions (#2801, decision 32). The read
    answers from that file, so it reads no partition and refuses nothing."""

    def test_the_stored_aggregate_answers_a_damaged_partition(self, tmp_path: Path) -> None:
        """The file was written from the bytes the save wrote, so it holds the right
        number, and the damage is reported by the read that needs the values."""
        # Arrange
        stored = _write_sound_partition(tmp_path)
        held = tmp_path / "aggregates.parquet"
        assert write_stored_aggregates(stored, held, stored.limits)
        _write_partition(tmp_path / "series", [(0, "1.0")])

        # Act
        found = read_selected_aggregates(
            _build_selected(2), stored, [SeriesAggregate.MEAN], stored.limits, held
        )

        # Assert
        assert [number[SeriesAggregate.MEAN] for number in found.values()] == [2.0]

    def test_a_stored_aggregate_of_another_length_is_left_for_the_query(
        self, tmp_path: Path
    ) -> None:
        """A file written for other partitions than these answers nothing, so the query
        runs and refuses the version as it does today."""
        # Arrange
        stored = _write_sound_partition(tmp_path)
        held = tmp_path / "aggregates.parquet"
        write_stored_aggregates(stored, held, stored.limits)

        # Act and assert
        with pytest.raises(IncompleteSeriesError, match="north"):
            read_selected_aggregates(
                _build_selected(3), stored, [SeriesAggregate.MEAN], stored.limits, held
            )

    def test_it_reads_no_partition(self, tmp_path: Path) -> None:
        # Arrange
        stored = _write_sound_partition(tmp_path)
        held = tmp_path / "aggregates.parquet"
        write_stored_aggregates(stored, held, stored.limits)

        # Act
        still_to_read = list_partition_pairs_still_to_read(
            _build_selected(2), held, [SeriesAggregate.MEAN], stored.limits
        )

        # Assert
        assert still_to_read == set()


def _write_sound_partition(tmp_path: Path) -> StoredSeries:
    _write_partition(tmp_path / "series", [(0, "1.0"), (1, "3.0")])
    return StoredSeries(tmp_path / "series", DuckdbLimits.build_default(tmp_path))


def test_a_series_whose_partitions_are_gone_is_refused(tmp_path: Path) -> None:
    # The document still holds the series, so its aggregate must be refused rather than
    # left out of the answer.
    stored = StoredSeries(tmp_path / "series", DuckdbLimits.build_default(tmp_path))

    with pytest.raises(IncompleteSeriesError, match="north"):
        read_selected_aggregates(_build_selected(2), stored, [SeriesAggregate.MEAN], stored.limits)
