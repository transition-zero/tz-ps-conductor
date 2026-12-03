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
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _series_aggregates
from tz_ps_datawarehouse.adapters.outbound.git_document_store._series_aggregates import (
    StoredAggregates,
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


class TestAWriteThatCannotStoreItsAggregates:
    """The file is best effort: it groups every value of the version, so a large one can
    outgrow the memory limit, and no reader needs it."""

    def test_a_refused_write_leaves_no_file_and_does_not_raise(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        stored = _write_sound_partition(tmp_path)
        aggregates_file = tmp_path / "aggregates.parquet"

        def refuse(limits: DuckdbLimits) -> Any:
            raise duckdb.OutOfMemoryException("the write outgrew its memory limit")

        monkeypatch.setattr(_series_aggregates, "_open_connection", refuse)

        # Act
        written = write_stored_aggregates(stored, aggregates_file, stored.limits)

        # Assert
        assert written is False
        assert not aggregates_file.exists()


class TestAVersionThatStoredItsAggregates:
    """A write stores each aggregate beside the partitions (#2801, decision 32). The read
    answers from that file, so it reads no partition and refuses nothing."""

    def test_the_stored_aggregate_answers_a_damaged_partition(self, tmp_path: Path) -> None:
        """The file was written from the bytes the save wrote, so it holds the right
        number, and the damage is reported by the read that needs the values."""
        # Arrange
        stored = _write_sound_partition(tmp_path)
        aggregates_file = tmp_path / "aggregates.parquet"
        assert write_stored_aggregates(stored, aggregates_file, stored.limits)
        _write_partition(tmp_path / "series", [(0, "1.0")])

        # Act
        found = read_selected_aggregates(
            _build_selected(2),
            stored,
            [SeriesAggregate.MEAN],
            stored.limits,
            _hold(2, aggregates_file, stored),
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
        aggregates_file = tmp_path / "aggregates.parquet"
        write_stored_aggregates(stored, aggregates_file, stored.limits)

        # Act and assert
        with pytest.raises(IncompleteSeriesError, match="north"):
            read_selected_aggregates(
                _build_selected(3),
                stored,
                [SeriesAggregate.MEAN],
                stored.limits,
                _hold(3, aggregates_file, stored),
            )

    def test_a_partition_damaged_before_the_write_stores_no_aggregate(self, tmp_path: Path) -> None:
        """A save can copy damaged partitions forward, so the write tests the indexes as
        the read does. The series gets no stored row, and the read refuses it."""
        # Arrange
        _write_partition(tmp_path / "series", [(0, "1.0"), (2, "3.0")])
        stored = StoredSeries(tmp_path / "series", DuckdbLimits.build_default(tmp_path))
        aggregates_file = tmp_path / "aggregates.parquet"
        write_stored_aggregates(stored, aggregates_file, stored.limits)

        # Act and assert
        with pytest.raises(MisindexedSeriesError, match="north"):
            read_selected_aggregates(
                _build_selected(2),
                stored,
                [SeriesAggregate.MEAN],
                stored.limits,
                _hold(2, aggregates_file, stored),
            )

    def test_a_file_holding_no_column_for_an_aggregate_is_left_for_the_query(
        self, tmp_path: Path
    ) -> None:
        """A release that adds a SeriesAggregate reads files an earlier one wrote. The
        missing column leaves the file unread rather than refusing the version."""
        # Arrange
        stored = _write_sound_partition(tmp_path)
        aggregates_file = tmp_path / "aggregates.parquet"
        connection = duckdb.connect()
        connection.execute(
            "CREATE TABLE a AS SELECT 'Load' AS component_type, 'north' AS component_name, "
            "'p_set' AS attribute, 2.0 AS mean, 2 AS length"
        )
        connection.execute(f"COPY a TO '{aggregates_file.as_posix()}' (FORMAT parquet)")
        connection.close()

        # Act
        wanted = [SeriesAggregate.MEAN, SeriesAggregate.MAX]
        found = read_selected_aggregates(
            _build_selected(2),
            stored,
            wanted,
            stored.limits,
            StoredAggregates.read(_build_selected(2), aggregates_file, wanted, stored.limits),
        )

        # Assert
        assert [number[SeriesAggregate.MAX] for number in found.values()] == [3.0]

    @pytest.mark.parametrize(
        "directory", ["mean=999", "plain"], ids=["named for a column", "plain"]
    )
    def test_a_directory_named_for_a_column_does_not_answer_for_the_file(
        self, tmp_path: Path, directory: str
    ) -> None:
        """DuckDB reads a "name=value" directory as a column of that name, so a storage
        root holding one would answer 999 for every series' mean."""
        # Arrange
        root = tmp_path / directory
        stored = _write_sound_partition(root)
        aggregates_file = root / "aggregates.parquet"
        write_stored_aggregates(stored, aggregates_file, stored.limits)

        # Act
        found = read_selected_aggregates(
            _build_selected(2),
            stored,
            [SeriesAggregate.MEAN],
            stored.limits,
            _hold(2, aggregates_file, stored),
        )

        # Assert
        assert [number[SeriesAggregate.MEAN] for number in found.values()] == [2.0]

    def test_a_storage_root_holding_a_glob_character_still_writes(self, tmp_path: Path) -> None:
        """A path naming a character class matches no file as a glob, and the write then
        raises rather than storing the aggregates of a version it is saving."""
        # Arrange
        stored = _write_sound_partition(tmp_path / "storage[old]")

        # Act
        written = write_stored_aggregates(
            stored, tmp_path / "storage[old]" / "aggregates.parquet", stored.limits
        )

        # Assert
        assert written

    def test_a_damaged_file_is_left_for_the_query(self, tmp_path: Path) -> None:
        """A file the reader cannot open at all answers nothing, as one holding no column
        for a newer aggregate does, so the partitions still answer."""
        # Arrange
        stored = _write_sound_partition(tmp_path)
        aggregates_file = tmp_path / "aggregates.parquet"
        write_stored_aggregates(stored, aggregates_file, stored.limits)
        aggregates_file.write_bytes(b"")

        # Act
        found = read_selected_aggregates(
            _build_selected(2),
            stored,
            [SeriesAggregate.MEAN],
            stored.limits,
            _hold(2, aggregates_file, stored),
        )

        # Assert
        assert [number[SeriesAggregate.MEAN] for number in found.values()] == [2.0]

    def test_it_reads_no_partition(self, tmp_path: Path) -> None:
        # Arrange
        stored = _write_sound_partition(tmp_path)
        aggregates_file = tmp_path / "aggregates.parquet"
        write_stored_aggregates(stored, aggregates_file, stored.limits)

        # Act
        still_to_read = StoredAggregates.read(
            _build_selected(2), aggregates_file, [SeriesAggregate.MEAN], stored.limits
        ).build_partitions_still_to_read()

        # Assert
        assert still_to_read == set()


def _hold(length: int, aggregates_file: Path, stored: StoredSeries) -> StoredAggregates:
    return StoredAggregates.read(
        _build_selected(length), aggregates_file, [SeriesAggregate.MEAN], stored.limits
    )


def _write_many_series(location: Path) -> None:
    location.mkdir(parents=True, exist_ok=True)
    values = ", ".join(
        f"('{component_type}', 'c', '{attribute}', {index}, {float(index)}::DOUBLE)"
        for component_type in ("Generator", "Load", "StorageUnit")
        for attribute in ("p", "q", "p_set")
        for index in range(3)
    )
    connection = duckdb.connect()
    connection.execute(f"CREATE TABLE s AS SELECT * FROM (VALUES {values}) AS t({_ROWS})")
    connection.execute(f"COPY s TO '{(location / 'part.parquet').as_posix()}' (FORMAT parquet)")
    connection.close()


def _write_sound_partition(root: Path) -> StoredSeries:
    _write_partition(root / "series", [(0, "1.0"), (1, "3.0")])
    return StoredSeries(root / "series", DuckdbLimits.build_default(root))


def test_a_series_whose_partitions_are_gone_is_refused(tmp_path: Path) -> None:
    # The document still holds the series, so its aggregate must be refused rather than
    # left out of the answer.
    stored = StoredSeries(tmp_path / "series", DuckdbLimits.build_default(tmp_path))

    with pytest.raises(IncompleteSeriesError, match="north"):
        read_selected_aggregates(_build_selected(2), stored, [SeriesAggregate.MEAN], stored.limits)
