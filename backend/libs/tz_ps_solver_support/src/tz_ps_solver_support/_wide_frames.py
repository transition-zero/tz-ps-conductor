"""A handover's long parquet table, as wide frames: timesteps down, one column per component."""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from typing import NamedTuple

import duckdb
import numpy as np
from numpy.typing import NDArray
from pandas import DataFrame
from tz_ps_duckdb_filesystem import SERIES_URL

from tz_ps_solver_support._duckdb import build_out_of_memory_error, encode_sql_literal

_FRAME_NAMES = "frame_names"

_PART_ROW_COUNT = 1_000_000


class RaggedSeriesError(ValueError):
    """A pair that is not one number for each component and each timestep."""

    def __init__(self, component_type: str, attribute: str, detail: str) -> None:
        super().__init__(f"series {attribute!r} of {component_type} {detail}")


@dataclass(frozen=True)
class WideFrame:
    component_type: str
    attribute: str
    frame: DataFrame


@dataclass(frozen=True)
class _TypeAndAttribute:
    """The component type and attribute that name one series group in the parquet."""

    component_type: str
    attribute: str


def read_wide_frames(
    connection: duckdb.DuckDBPyConnection, timesteps: Sequence[str]
) -> Iterator[WideFrame]:
    try:
        for pair in _read_pairs(connection):
            yield _read_one_frame(connection, pair, timesteps)
    except duckdb.OutOfMemoryException as error:
        raise build_out_of_memory_error(error) from error


def _read_pairs(connection: duckdb.DuckDBPyConnection) -> list[_TypeAndAttribute]:
    found = connection.execute(
        "SELECT DISTINCT component_type, attribute "
        f"FROM read_parquet({encode_sql_literal(SERIES_URL)}) "
        "ORDER BY component_type, attribute"
    ).fetchall()
    return [
        _TypeAndAttribute(str(component_type), str(attribute))
        for component_type, attribute in found
    ]


def _read_one_frame(
    connection: duckdb.DuckDBPyConnection, pair: _TypeAndAttribute, timesteps: Sequence[str]
) -> WideFrame:
    names = _create_frame_names(connection, pair)
    rows = _validate_series_is_not_ragged(connection, pair, len(names), len(timesteps))
    grid = _FrameGrid.build_empty(len(timesteps), len(names))
    reader = _PartReader(connection, pair, len(names))
    for file_name, row_count in _list_files(connection):
        for low in range(0, row_count, _PART_ROW_COUNT):
            grid.set_part(reader.read_part(file_name, low))
    frame = grid.build_frame(pair, rows, timesteps, names)
    return WideFrame(pair.component_type, pair.attribute, frame)


def _create_frame_names(
    connection: duckdb.DuckDBPyConnection, pair: _TypeAndAttribute
) -> list[str]:
    """The lexical order is the column order of the frame, and ``name_index`` is where a
    part read puts each value. ``gen_10`` sorts before ``gen_2``."""
    connection.execute(
        f"CREATE OR REPLACE TEMP TABLE {_FRAME_NAMES} AS SELECT component_name, "
        "(row_number() OVER (ORDER BY component_name) - 1)::BIGINT AS name_index FROM "
        f"(SELECT DISTINCT component_name FROM read_parquet({encode_sql_literal(SERIES_URL)}) "
        f"WHERE component_type = {encode_sql_literal(pair.component_type)} "
        f"AND attribute = {encode_sql_literal(pair.attribute)})"
    )
    found = connection.execute(
        f"SELECT component_name FROM {_FRAME_NAMES} ORDER BY name_index"
    ).fetchall()
    return [str(name) for (name,) in found]


def _validate_series_is_not_ragged(
    connection: duckdb.DuckDBPyConnection, pair: _TypeAndAttribute, names: int, timesteps: int
) -> int:
    """The row count and the range of the indexes, which bound every position a part read
    computes. The lowest index needs its own check: coordinates -1 and 1 over two
    timesteps are two distinct indexes whose highest is 1, and the frame would read the
    -1 row as timestep 0.

    Warning: do not count the distinct coordinates here. A ``count(DISTINCT ...)`` over
    the pairs of name and index holds one row for each value and does not spill, so a
    frame larger than the memory limit fails. ``_FrameGrid`` finds a repeated coordinate
    from the slot it leaves empty instead.
    """
    found = connection.execute(
        "SELECT count(*), min(timestep_index), max(timestep_index) "
        f"FROM read_parquet({encode_sql_literal(SERIES_URL)}) "
        "WHERE component_type = ? AND attribute = ?",
        [pair.component_type, pair.attribute],
    ).fetchone()
    assert found is not None
    rows, lowest, highest = int(found[0]), int(found[1] or 0), int(found[2] or 0)
    expected = names * timesteps
    if rows != expected:
        detail = f"holds {rows} value(s); a rectangle over its components needs {expected}"
    elif lowest != 0 or highest != timesteps - 1:
        detail = f"names timesteps {lowest} to {highest} where the network holds {timesteps}"
    else:
        return rows
    raise RaggedSeriesError(pair.component_type, pair.attribute, detail)


def _list_files(connection: duckdb.DuckDBPyConnection) -> list[tuple[str, int]]:
    """Read from the footer, so no row is read to count them."""
    found = connection.execute(
        f"SELECT file_name, num_rows FROM parquet_file_metadata({encode_sql_literal(SERIES_URL)}) "
        "ORDER BY file_name"
    ).fetchall()
    return [(str(file_name), int(row_count)) for file_name, row_count in found]


class _Part(NamedTuple):
    positions: NDArray[np.int64]
    values: NDArray[np.float64]


@dataclass(frozen=True)
class _PartReader:
    """Part by part, so DuckDB holds a million values of the frame rather than all of
    them."""

    connection: duckdb.DuckDBPyConnection
    pair: _TypeAndAttribute
    name_count: int

    def read_part(self, file_name: str, low: int) -> _Part:
        # The filter on file_row_number lets DuckDB skip every other row group.
        found = self.connection.execute(
            "SELECT stored.timestep_index::BIGINT * ? + names.name_index AS position, "
            f"stored.value FROM read_parquet({encode_sql_literal(file_name)}, "
            f"file_row_number=true) AS stored JOIN {_FRAME_NAMES} AS names "
            "USING (component_name) WHERE stored.component_type = ? AND stored.attribute = ? "
            "AND stored.file_row_number >= ? AND stored.file_row_number < ?",
            [
                self.name_count,
                self.pair.component_type,
                self.pair.attribute,
                low,
                low + _PART_ROW_COUNT,
            ],
        ).fetchnumpy()
        return _Part(
            np.asarray(found["position"], dtype=np.int64),
            np.asarray(found["value"], dtype=np.float64),
        )


@dataclass(frozen=True)
class _FrameGrid:
    """The frame's numbers as one flat array, timestep by timestep, and a mark for each
    one a part read has placed."""

    values: NDArray[np.float64]
    is_placed: NDArray[np.bool_]

    @classmethod
    def build_empty(cls, timesteps: int, names: int) -> _FrameGrid:
        total = timesteps * names
        return cls(np.empty(total, dtype=np.float64), np.zeros(total, dtype=np.bool_))

    def set_part(self, part: _Part) -> None:
        self.values[part.positions] = part.values
        self.is_placed[part.positions] = True

    def build_frame(
        self,
        pair: _TypeAndAttribute,
        rows: int,
        timesteps: Sequence[str],
        names: Sequence[str],
    ) -> DataFrame:
        self._validate_every_coordinate_placed(pair, rows)
        return DataFrame(
            self.values.reshape(len(timesteps), len(names)),
            index=list(timesteps),
            columns=list(names),
        )

    def _validate_every_coordinate_placed(self, pair: _TypeAndAttribute, rows: int) -> None:
        """A duplicate coordinate can stand in for a missing one without changing the row
        count, and the frame would then hold another component's number, or another
        timestep's."""
        placed = int(self.is_placed.sum())
        if placed == rows:
            return
        raise RaggedSeriesError(
            pair.component_type,
            pair.attribute,
            f"holds {rows} value(s) over {placed} distinct coordinate(s)",
        )
