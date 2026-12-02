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
from tz_ps_datawarehouse.adapters.outbound.git_document_store._selected_series import (
    SelectedDocument,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._series_aggregates import (
    read_selected_aggregates,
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


def _build_selected(length: int) -> SelectedDocument:
    return SelectedDocument.build(_build_document(length), dict)


def _build_document(length: int) -> dict[str, Any]:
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


def test_a_series_whose_partitions_are_gone_is_refused(tmp_path: Path) -> None:
    # The document still holds the series, so its aggregate must be refused rather than
    # left out of the answer.
    stored = StoredSeries(tmp_path / "series", DuckdbLimits.build_default(tmp_path))

    with pytest.raises(IncompleteSeriesError, match="north"):
        read_selected_aggregates(_build_selected(2), stored, [SeriesAggregate.MEAN], stored.limits)
