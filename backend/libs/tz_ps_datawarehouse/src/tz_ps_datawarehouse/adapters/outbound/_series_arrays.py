"""The values of many series, read back from parquet in parts into one array for each."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, NamedTuple

import numpy as np
import numpy.typing as npt
from tz_ps_models import FloatArray, SeriesIdentity

from tz_ps_datawarehouse._sql import encode_sql_literal
from tz_ps_datawarehouse.adapters.outbound._series_view import PART_VALUE_COUNT
from tz_ps_datawarehouse.errors import MisindexedValuesError

if TYPE_CHECKING:
    import duckdb

_HELD = "held_series"

_IDENTITY_COLUMNS = ", ".join(SeriesIdentity._fields)

_IS_HELD = "value IS NOT NULL AND timestep_index IS NOT NULL"
"""A row that fails it counts as absent, so its series reads as shorter than the document
says."""


@dataclass(frozen=True)
class MisindexedSeries:
    identity: SeriesIdentity
    reason: str


def find_misindexed_series(
    identity: SeriesIdentity, length: int, lowest: int, highest: int
) -> MisindexedSeries | None:
    """The one test of a stored series' indexes, which the values read and the aggregate
    read both apply, so neither can drift from the other.

    A repeated index with a gap beside it passes, because counting the indexes that occur
    once each costs the read about 85 more bytes for each value, which
    ``test_warehouse_memory.py`` bounds at 2 for the aggregates and 24 for the values.
    """
    if lowest == 0 and highest == length - 1:
        return None
    return MisindexedSeries(
        identity,
        f"series {identity.attribute!r} of {identity.component_type} "
        f"{identity.component_name!r} holds {length} row(s) whose timestep indexes run "
        f"{lowest} to {highest}",
    )


class MisindexedSeriesError(MisindexedValuesError):
    """Parquet series whose timestep indexes are not ``0`` to ``count - 1`` once each.

    ``read_lengths`` counts the rows and a read puts each value at the place its index names,
    so a gap or a duplicate would give a series with values at the wrong timesteps. Its own
    type so an adapter can report the parquet as corrupt.
    """

    def __init__(self, misindexed: Sequence[MisindexedSeries]) -> None:
        super().__init__("; ".join(series.reason for series in misindexed))
        self.misindexed = tuple(misindexed)


@dataclass(frozen=True)
class _HeldSeries:
    identity: SeriesIdentity
    length: int
    start: int
    """Where the series begins in the one array every series of the read shares."""


def read_series_arrays(
    connection: duckdb.DuckDBPyConnection, pattern: str, wanted: str | None = None
) -> dict[SeriesIdentity, FloatArray]:
    """Every series in the parquet files ``pattern`` names, or each one that the table
    ``wanted`` names, as a read-only array in timestep order.

    Each part of ``PART_VALUE_COUNT`` rows of one file goes straight to its place in the
    array, so DuckDB neither sorts the values nor holds them all at once. Raises
    MisindexedSeriesError for a series whose indexes are not ``0`` to ``count - 1`` once each.
    """
    source = _build_source(pattern)
    held = _create_held_series(connection, source, wanted)
    arrays = _SeriesArrays.build_empty(held)
    for file_name, row_count in _list_files(connection, pattern):
        for low in range(0, row_count, PART_VALUE_COUNT):
            arrays.set_part(_read_part(connection, file_name, low))
    return arrays.build_series_values()


def _build_source(pattern: str) -> str:
    return (
        f"read_parquet({encode_sql_literal(pattern)}, hive_partitioning=true, file_row_number=true)"
    )


def _create_held_series(
    connection: duckdb.DuckDBPyConnection, source: str, wanted: str | None
) -> list[_HeldSeries]:
    selected = f"SEMI JOIN {wanted} USING ({_IDENTITY_COLUMNS})" if wanted else ""
    connection.execute(
        f"CREATE TEMP TABLE {_HELD} AS SELECT *, "
        f"(sum(length) OVER (ORDER BY {_IDENTITY_COLUMNS}) - length)::BIGINT AS start "
        f"FROM (SELECT {_IDENTITY_COLUMNS}, count(*) AS length, "
        "min(timestep_index) AS lowest, max(timestep_index) AS highest "
        f"FROM {source} {selected} WHERE {_IS_HELD} GROUP BY ALL)"
    )
    found = connection.execute(
        f"SELECT {_IDENTITY_COLUMNS}, length, start, lowest, highest FROM {_HELD} ORDER BY start"
    ).fetchall()
    return _build_held_series_or_raise(found)


def _build_held_series_or_raise(found: Sequence[tuple[Any, ...]]) -> list[_HeldSeries]:
    held: list[_HeldSeries] = []
    misindexed: list[MisindexedSeries] = []
    for row in found:
        component_type, component_name, attribute = row[:3]
        length, start, lowest, highest = row[3:]
        identity = SeriesIdentity(str(component_type), str(component_name), str(attribute))
        held.append(_HeldSeries(identity, int(length), int(start)))
        found_fault = find_misindexed_series(identity, int(length), int(lowest), int(highest))
        if found_fault is not None:
            misindexed.append(found_fault)
    if misindexed:
        raise MisindexedSeriesError(misindexed)
    return held


def _list_files(connection: duckdb.DuckDBPyConnection, pattern: str) -> list[tuple[str, int]]:
    """Read from each file's footer, so no row is read to count them."""
    found = connection.execute(
        "SELECT file_name, num_rows FROM parquet_file_metadata(?) ORDER BY file_name", [pattern]
    ).fetchall()
    return [(str(file_name), int(row_count)) for file_name, row_count in found]


class _Part(NamedTuple):
    positions: npt.NDArray[np.int64]
    values: npt.NDArray[np.float64]


def _read_part(connection: duckdb.DuckDBPyConnection, file_name: str, low: int) -> _Part:
    """Reads the one file, not the pattern, so a version of N files scans each file once.
    The filter on ``file_row_number`` lets DuckDB skip every other row group."""
    found = connection.execute(
        f"SELECT {_HELD}.start + stored.timestep_index AS position, stored.value "
        f"FROM {_build_source(file_name)} AS stored JOIN {_HELD} USING ({_IDENTITY_COLUMNS}) "
        "WHERE stored.file_row_number >= ? "
        f"AND stored.file_row_number < ? AND {_IS_HELD}",
        [low, low + PART_VALUE_COUNT],
    ).fetchnumpy()
    return _Part(
        np.asarray(found["position"], dtype=np.int64), np.asarray(found["value"], dtype=np.float64)
    )


@dataclass(frozen=True)
class _SeriesArrays:
    held: list[_HeldSeries]
    values: npt.NDArray[np.float64]
    is_placed: npt.NDArray[np.bool_]

    @classmethod
    def build_empty(cls, held: list[_HeldSeries]) -> _SeriesArrays:
        total = sum(series.length for series in held)
        return cls(held, np.empty(total, dtype=np.float64), np.zeros(total, dtype=np.bool_))

    def set_part(self, part: _Part) -> None:
        self.values[part.positions] = part.values
        self.is_placed[part.positions] = True

    def build_series_values(self) -> dict[SeriesIdentity, FloatArray]:
        """Raises MisindexedSeriesError for a series that holds an index twice: its count
        and its lowest and highest index are right, so it leaves another index out."""
        self._validate_every_value_placed()
        self.values.flags.writeable = False
        return {
            series.identity: self.values[series.start : series.start + series.length]
            for series in self.held
        }

    def _validate_every_value_placed(self) -> None:
        misindexed = [
            MisindexedSeries(
                series.identity,
                f"series {series.identity.attribute!r} of {series.identity.component_type} "
                f"{series.identity.component_name!r} holds a timestep index more than once",
            )
            for series in self.held
            if not self.is_placed[series.start : series.start + series.length].all()
        ]
        if misindexed:
            raise MisindexedSeriesError(misindexed)
