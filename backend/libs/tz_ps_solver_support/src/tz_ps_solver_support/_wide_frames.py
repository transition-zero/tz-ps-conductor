"""A handover's long parquet table, as wide frames: timesteps down, one column per component."""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from dataclasses import dataclass

import duckdb
import numpy as np
from numpy.typing import NDArray
from pandas import DataFrame
from tz_ps_duckdb_filesystem import SERIES_URL

from tz_ps_solver_support._duckdb import build_out_of_memory_error, encode_sql_literal

_FRAME_NAMES = "frame_names"

_BATCH_ROW_COUNT = 1_000_000
"""The rows one batch carries out of DuckDB, so neither side holds a whole frame twice."""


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
    _read_into_grid(connection, pair, len(names), grid)
    frame = grid.build_frame(pair, rows, timesteps, names)
    return WideFrame(pair.component_type, pair.attribute, frame)


def _create_frame_names(
    connection: duckdb.DuckDBPyConnection, pair: _TypeAndAttribute
) -> list[str]:
    """The lexical order is the column order of the frame, and ``name_index`` is the column
    each value goes in. ``gen_10`` sorts before ``gen_2``."""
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
    """The row count and the range of the indexes, which bound every position the read
    computes. The lowest index needs its own check: coordinates -1 and 1 over two timesteps
    are two distinct indexes whose highest is 1, and a negative position would place that
    value from the end of the grid.

    Warning: do not count the distinct coordinates here. A ``count(DISTINCT ...)`` over the
    pairs of name and index holds one row for each value and does not spill, so it needed
    about 8 GiB for one frame of 228.9 million values and failed under the 1 GiB limit.
    ``_FrameGrid`` finds a repeated coordinate from the slot it leaves empty instead.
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


def _read_into_grid(
    connection: duckdb.DuckDBPyConnection,
    pair: _TypeAndAttribute,
    name_count: int,
    grid: _FrameGrid,
) -> None:
    """One statement for the whole frame, read out in batches.

    Warning: do not read a frame in parts, one statement for each window of rows. Each
    statement prunes every row group of the object again, and a handover is one large file,
    so on a solved network of 43,788 components and 8,760 timesteps that measured 9,313
    statements and 42 minutes against 65 statements and 28 seconds here. The batches, not a
    second statement, are what bounds the memory.
    """
    batches = connection.execute(
        "SELECT stored.timestep_index::BIGINT * ? + names.name_index AS position, "
        f"stored.value FROM read_parquet({encode_sql_literal(SERIES_URL)}) AS stored "
        f"JOIN {_FRAME_NAMES} AS names USING (component_name) "
        "WHERE stored.component_type = ? AND stored.attribute = ?",
        [name_count, pair.component_type, pair.attribute],
    ).to_arrow_reader(_BATCH_ROW_COUNT)
    for batch in batches:
        grid.set_batch(
            np.asarray(batch.column("position"), dtype=np.int64),
            np.asarray(batch.column("value"), dtype=np.float64),
        )


@dataclass(frozen=True)
class _FrameGrid:
    """The frame's numbers as one flat array, timestep by timestep, and a mark for each one
    the read has placed."""

    values: NDArray[np.float64]
    is_placed: NDArray[np.bool_]

    @classmethod
    def build_empty(cls, timesteps: int, names: int) -> _FrameGrid:
        total = timesteps * names
        return cls(np.empty(total, dtype=np.float64), np.zeros(total, dtype=np.bool_))

    def set_batch(self, positions: NDArray[np.int64], values: NDArray[np.float64]) -> None:
        self.values[positions] = values
        self.is_placed[positions] = True

    def build_frame(
        self,
        pair: _TypeAndAttribute,
        rows: int,
        timesteps: Sequence[str],
        names: Sequence[str],
    ) -> DataFrame:
        self._validate_every_coordinate_placed(pair, rows)
        # The frame holds this grid's numbers rather than a copy of them, which halves what
        # one frame costs, so no caller may read a grid again after it builds the frame.
        return DataFrame(
            self.values.reshape(len(timesteps), len(names)),
            index=list(timesteps),
            columns=list(names),
            copy=False,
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
