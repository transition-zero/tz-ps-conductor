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
    names = _read_component_names(connection, pair)
    _validate_series_is_not_ragged(connection, pair, len(names), len(timesteps))
    values = _read_values(connection, pair)
    frame = DataFrame(
        values.reshape(len(timesteps), len(names)), index=list(timesteps), columns=names
    )
    return WideFrame(pair.component_type, pair.attribute, frame)


def _validate_series_is_not_ragged(
    connection: duckdb.DuckDBPyConnection, pair: _TypeAndAttribute, names: int, timesteps: int
) -> None:
    """The grid, not the row count. A duplicate coordinate can stand in for a missing one
    without changing the count, and the reshape would then put values in another
    component's column or another timestep's row. The lowest index needs its own check:
    coordinates -1 and 1 over two timesteps are two distinct indexes whose highest is 1,
    and the reshape would read the -1 row as timestep 0.
    """
    found = connection.execute(
        "SELECT count(*), count(DISTINCT (component_name, timestep_index)), "
        "min(timestep_index), max(timestep_index) "
        f"FROM read_parquet({encode_sql_literal(SERIES_URL)}) "
        "WHERE component_type = ? AND attribute = ?",
        [pair.component_type, pair.attribute],
    ).fetchone()
    assert found is not None
    rows, coordinates = int(found[0]), int(found[1])
    lowest, highest = int(found[2] or 0), int(found[3] or 0)
    expected = names * timesteps
    if rows != expected:
        detail = f"holds {rows} value(s); a rectangle over its components needs {expected}"
    elif coordinates != rows:
        detail = f"holds {rows} value(s) over {coordinates} distinct coordinate(s)"
    elif lowest != 0 or highest != timesteps - 1:
        detail = f"names timesteps {lowest} to {highest} where the network holds {timesteps}"
    else:
        return
    raise RaggedSeriesError(pair.component_type, pair.attribute, detail)


def _read_component_names(
    connection: duckdb.DuckDBPyConnection, pair: _TypeAndAttribute
) -> list[str]:
    found = connection.execute(
        f"SELECT DISTINCT component_name FROM read_parquet({encode_sql_literal(SERIES_URL)}) "
        "WHERE component_type = ? AND attribute = ? ORDER BY component_name",
        [pair.component_type, pair.attribute],
    ).fetchall()
    return [str(name) for (name,) in found]


def _read_values(
    connection: duckdb.DuckDBPyConnection, pair: _TypeAndAttribute
) -> NDArray[np.float64]:
    """Warning: the ORDER BY is the whole correctness of the reshape.

    Dropped, the rows arrive in the parquet's insertion order while
    ``_read_component_names`` answers the lexical one, so one component's numbers land in
    another's column and nothing
    reports it. ``gen_10`` sorts before ``gen_2``.
    """
    # fetchnumpy keeps the numbers in one array, so no value becomes a Python float.
    found = connection.execute(
        f"SELECT value FROM read_parquet({encode_sql_literal(SERIES_URL)}) "
        "WHERE component_type = ? AND attribute = ? "
        "ORDER BY timestep_index, component_name",
        [pair.component_type, pair.attribute],
    ).fetchnumpy()["value"]
    # The column is DOUBLE, so this is a no-op view rather than a copy of the numbers.
    return np.asarray(found, dtype=np.float64)
