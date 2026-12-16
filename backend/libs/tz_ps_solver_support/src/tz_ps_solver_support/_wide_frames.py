"""A handover's long parquet table, as wide frames: timesteps down, one column per component."""

from __future__ import annotations

from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass
from uuid import uuid4

import duckdb
import numpy as np
from numpy.typing import NDArray
from pandas import DataFrame
from tz_ps_duckdb_filesystem import SERIES_URL
from tz_ps_models import WHOLE_AXIS, TimestepWindow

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


@dataclass(frozen=True)
class _PlannedFrame:
    pair: _TypeAndAttribute
    names: tuple[str, ...]
    names_table: str
    """The temporary table of ``names``, which places each value in its column."""


@dataclass(frozen=True)
class FramePlan:
    """The series groups a read keeps, each with its component names and checked against
    the whole horizon, so a read of one window repeats none of that work."""

    timesteps: tuple[str, ...]
    frames: tuple[_PlannedFrame, ...]

    @property
    def column_count(self) -> int:
        return sum(len(planned.names) for planned in self.frames)


@dataclass(frozen=True)
class _FrameRange:
    start: int
    stop: int

    @classmethod
    def build_from(cls, window: TimestepWindow, timestep_count: int) -> _FrameRange:
        return cls(window.start, timestep_count if window.stop is None else window.stop)

    @property
    def length(self) -> int:
        return self.stop - self.start


def read_wide_frames(
    connection: duckdb.DuckDBPyConnection, timesteps: Sequence[str]
) -> Iterator[WideFrame]:
    plan = create_frame_plan(connection, timesteps, _is_every_pair_kept)
    yield from read_planned_frames(connection, plan, WHOLE_AXIS)


def create_frame_plan(
    connection: duckdb.DuckDBPyConnection,
    timesteps: Sequence[str],
    is_kept: Callable[[str, str], bool],
) -> FramePlan:
    """Each table it creates lives as long as ``connection``, under a name of this plan's
    own."""
    prefix = f"{_FRAME_NAMES}_{uuid4().hex}"
    try:
        pairs = _read_pairs(connection)
        kept = [pair for pair in pairs if is_kept(pair.component_type, pair.attribute)]
        frames = tuple(
            _create_planned_frame(connection, pair, len(timesteps), f"{prefix}_{position}")
            for position, pair in enumerate(kept)
        )
    except duckdb.OutOfMemoryException as error:
        raise build_out_of_memory_error(error) from error
    return FramePlan(tuple(timesteps), frames)


def read_planned_frames(
    connection: duckdb.DuckDBPyConnection, plan: FramePlan, window: TimestepWindow
) -> Iterator[WideFrame]:
    """A frame of a window holds the window's timesteps alone."""
    frame_range = _FrameRange.build_from(window, len(plan.timesteps))
    try:
        for planned in plan.frames:
            yield _read_one_frame(connection, planned, plan.timesteps, frame_range)
    except duckdb.OutOfMemoryException as error:
        raise build_out_of_memory_error(error) from error


def _is_every_pair_kept(component_type: str, attribute: str) -> bool:
    return True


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


def _create_planned_frame(
    connection: duckdb.DuckDBPyConnection,
    pair: _TypeAndAttribute,
    timestep_count: int,
    names_table: str,
) -> _PlannedFrame:
    names = _create_frame_names(connection, pair, names_table)
    _validate_series_is_not_ragged(connection, pair, len(names), timestep_count)
    return _PlannedFrame(pair, tuple(names), names_table)


def _read_one_frame(
    connection: duckdb.DuckDBPyConnection,
    planned: _PlannedFrame,
    timesteps: Sequence[str],
    frame_range: _FrameRange,
) -> WideFrame:
    grid = _FrameGrid.build_empty(frame_range.length, len(planned.names))
    _read_into_grid(connection, planned, frame_range, grid)
    frame = grid.build_frame(
        planned.pair, timesteps[frame_range.start : frame_range.stop], planned.names
    )
    return WideFrame(planned.pair.component_type, planned.pair.attribute, frame)


def _create_frame_names(
    connection: duckdb.DuckDBPyConnection, pair: _TypeAndAttribute, names_table: str
) -> list[str]:
    """The lexical order is the column order of the frame, and ``name_index`` is the column
    each value goes in. ``gen_10`` sorts before ``gen_2``."""
    connection.execute(
        f"CREATE OR REPLACE TEMP TABLE {names_table} AS SELECT component_name, "
        "(row_number() OVER (ORDER BY component_name) - 1)::BIGINT AS name_index FROM "
        f"(SELECT DISTINCT component_name FROM read_parquet({encode_sql_literal(SERIES_URL)}) "
        f"WHERE component_type = {encode_sql_literal(pair.component_type)} "
        f"AND attribute = {encode_sql_literal(pair.attribute)})"
    )
    found = connection.execute(
        f"SELECT component_name FROM {names_table} ORDER BY name_index"
    ).fetchall()
    return [str(name) for (name,) in found]


def _validate_series_is_not_ragged(
    connection: duckdb.DuckDBPyConnection, pair: _TypeAndAttribute, names: int, timesteps: int
) -> None:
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
        return
    raise RaggedSeriesError(pair.component_type, pair.attribute, detail)


def _read_into_grid(
    connection: duckdb.DuckDBPyConnection,
    planned: _PlannedFrame,
    frame_range: _FrameRange,
    grid: _FrameGrid,
) -> None:
    """One statement for the frame's timesteps, read out in batches.

    Warning: do not read the timesteps of one frame in several statements. Each statement
    prunes every row group of the object again, and a handover is one large file, so on a
    solved network of 43,788 components and 8,760 timesteps that measured 9,313 statements
    and 42 minutes against 65 statements and 28 seconds here. The batches, not a second
    statement, are what bounds the memory of the read. A measures job reads each frame once
    for each timestep window, so its statements are the frames times the windows: every
    measure over 5,000 timesteps took 2.6 seconds in one window and 43 seconds in 186.
    """
    batches = connection.execute(
        "SELECT (stored.timestep_index::BIGINT - ?) * ? + names.name_index AS position, "
        f"stored.value FROM read_parquet({encode_sql_literal(SERIES_URL)}) AS stored "
        f"JOIN {planned.names_table} AS names USING (component_name) "
        "WHERE stored.component_type = ? AND stored.attribute = ? "
        "AND stored.timestep_index >= ? AND stored.timestep_index < ?",
        [
            frame_range.start,
            grid.name_count,
            planned.pair.component_type,
            planned.pair.attribute,
            frame_range.start,
            frame_range.stop,
        ],
    ).to_arrow_reader(_BATCH_ROW_COUNT)
    for batch in batches:
        grid.set_batch(
            np.asarray(batch.column("position"), dtype=np.int64),
            np.asarray(batch.column("value"), dtype=np.float64),
        )


@dataclass
class _FrameGrid:
    """The frame's numbers as one flat array, timestep by timestep, a mark for each one
    the read has placed, and how many rows the read gave."""

    values: NDArray[np.float64]
    is_placed: NDArray[np.bool_]
    name_count: int
    read_count: int = 0

    @classmethod
    def build_empty(cls, timesteps: int, names: int) -> _FrameGrid:
        total = timesteps * names
        return cls(np.empty(total, dtype=np.float64), np.zeros(total, dtype=np.bool_), names)

    def set_batch(self, positions: NDArray[np.int64], values: NDArray[np.float64]) -> None:
        self.values[positions] = values
        self.is_placed[positions] = True
        self.read_count += len(positions)

    def build_frame(
        self, pair: _TypeAndAttribute, timesteps: Sequence[str], names: Sequence[str]
    ) -> DataFrame:
        self._validate_every_coordinate_placed(pair)
        # The frame holds this grid's numbers rather than a copy of them, which halves what
        # one frame costs, so no caller may read a grid again after it builds the frame.
        return DataFrame(
            self.values.reshape(len(timesteps), len(names)),
            index=list(timesteps),
            columns=list(names),
            copy=False,
        )

    def _validate_every_coordinate_placed(self, pair: _TypeAndAttribute) -> None:
        """A duplicate coordinate can stand in for a missing one without changing the row
        count, and the frame would then hold another component's number, or another
        timestep's."""
        placed = int(self.is_placed.sum())
        if placed == self.read_count == len(self.values):
            return
        raise RaggedSeriesError(
            pair.component_type,
            pair.attribute,
            f"holds {self.read_count} value(s) over {placed} distinct coordinate(s)",
        )
