"""What a solve produced, written into the objects of the output handover."""

from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Any

import duckdb
import numpy as np
from pandas import DataFrame
from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS, RUN_VALUES_URL, SERIES_URL
from tz_ps_models import COMPUTED_MEASURES_KEY, RUN_VALUES_COLUMNS, SERIES_COLUMNS
from tz_ps_ports import NetworkHandover, SolveLimits

from tz_ps_solver_support._duckdb import (
    build_out_of_memory_error,
    encode_sql_literal,
    open_connection,
)
from tz_ps_solver_support._output_document import SolvedFrame, SolvedNetwork

_TIMESTEP_INDEX = "timestep_index"

_NO_ROWS = (
    "SELECT NULL::VARCHAR AS component_type, NULL::VARCHAR AS component_name, "
    "NULL::VARCHAR AS attribute, NULL::INTEGER AS timestep_index, NULL::DOUBLE AS value "
    "WHERE false"
)
"""A solve that produced no series still writes the object, because the warehouse groups
it to discover which series the handover holds and does not ask whether it is there."""

_RUN_VALUE_TYPES = {
    "kind": "VARCHAR",
    "name": "VARCHAR",
    "component_type": "VARCHAR",
    "component_name": "VARCHAR",
    "bus": "VARCHAR",
    "timestep_index": "INTEGER",
    "value": "DOUBLE",
    "coordinates": "VARCHAR",
}

_COLUMNS_A_SOLVER_MAY_OMIT = frozenset({"coordinates"})
"""Written as NULL, which is a row that names no label. A solver written before the column
hands over a frame without it."""

_REGISTERED_RUN_VALUES = "solved_run_values"


def write_output_handover(
    handover: NetworkHandover, solved: SolvedNetwork, limits: SolveLimits | None
) -> None:
    try:
        _write_topology(handover, solved.document)
        with open_connection(handover, limits) as connection:
            _write_series(connection, solved.frames)
            if handover.run_values is not None:
                _write_run_values(connection, solved.run_values, solved.measures)
    except Exception as error:
        # A write through a handover commits when its stream closes, so a half
        # written object outlives the failure unless this takes it back out.
        handover.discard()
        if isinstance(error, duckdb.OutOfMemoryException):
            raise build_out_of_memory_error(error) from error
        raise


def _write_topology(handover: NetworkHandover, document: dict[str, Any]) -> None:
    with handover.open_topology_for_write() as stream:
        stream.write(json.dumps(document, indent=2).encode("utf-8"))


def _write_series(connection: duckdb.DuckDBPyConnection, frames: tuple[SolvedFrame, ...]) -> None:
    for position, solved_frame in enumerate(frames):
        connection.register(
            _build_registered_name(position), _build_indexed_frame(solved_frame.frame)
        )
    connection.execute(
        f"COPY ({_build_every_frame_query(frames)}) "
        f"TO {encode_sql_literal(SERIES_URL)} ({PARQUET_COPY_OPTIONS})"
    )


def write_run_values(
    handover: NetworkHandover,
    run_values: DataFrame,
    measures: Sequence[str],
    limits: SolveLimits | None,
) -> None:
    """Writes the handover's run values object alone, for work that reads a solved
    network rather than solving one. ``measures`` names every measure computed, as
    ``SolvedNetwork.measures`` does."""
    try:
        with open_connection(handover, limits) as connection:
            _write_run_values(connection, run_values, measures)
    except Exception as error:
        if handover.run_values is not None:
            handover.run_values.discard()
        if isinstance(error, duckdb.OutOfMemoryException):
            raise build_out_of_memory_error(error) from error
        raise


def _write_run_values(
    connection: duckdb.DuckDBPyConnection, run_values: DataFrame | None, measures: Sequence[str]
) -> None:
    """Written whether or not the solve computed any, so that a version's empty set of run
    values reads apart from one written before they existed."""
    if run_values is None:
        projection = ", ".join(
            f"NULL::{_RUN_VALUE_TYPES[name]} AS {name}" for name in RUN_VALUES_COLUMNS
        )
        query = f"SELECT {projection} WHERE false"
    else:
        connection.register(_REGISTERED_RUN_VALUES, run_values)
        absent = _COLUMNS_A_SOLVER_MAY_OMIT.difference(run_values.columns)
        projection = ", ".join(
            f"{'NULL' if name in absent else name}::{_RUN_VALUE_TYPES[name]} AS {name}"
            for name in RUN_VALUES_COLUMNS
        )
        query = f"SELECT {projection} FROM {_REGISTERED_RUN_VALUES}"
    metadata = f"KV_METADATA {{{COMPUTED_MEASURES_KEY}: {encode_sql_literal(','.join(measures))}}}"
    connection.execute(
        f"COPY ({query}) TO {encode_sql_literal(RUN_VALUES_URL)} "
        f"({PARQUET_COPY_OPTIONS}, {metadata})"
    )


def _build_every_frame_query(frames: tuple[SolvedFrame, ...]) -> str:
    """DuckDB reads each frame's numpy buffers where they are, so no solved number
    becomes a Python float. UNPIVOT does the wide-to-long turn in the engine.

    DuckDB reads a pandas NaN as NULL, and UNPIVOT drops a NULL unless told to include
    it, which would leave a timestep missing and the warehouse refusing the series. Only
    the standard UNPIVOT form takes INCLUDE NULLS; the projection turns NULL back into NaN.
    """
    if not frames:
        return _NO_ROWS
    return " UNION ALL BY NAME ".join(
        f"SELECT {_build_projection(solved_frame)} FROM (FROM "
        f"{_build_registered_name(position)} UNPIVOT INCLUDE NULLS "
        f"(value FOR name IN ({_build_named_columns(solved_frame.frame)})))"
        for position, solved_frame in enumerate(frames)
    )


def _build_registered_name(position: int) -> str:
    return f"frame_{position}"


def _build_column_name(position: int) -> str:
    return f"c{position}"


def _build_named_columns(frame: DataFrame) -> str:
    """Each column by its position, answered under its component's name. The name is a
    value here, never a DuckDB column: DuckDB's column names ignore letter case, so it
    registers ``bus a`` beside ``bus A`` as ``bus a_1``."""
    return ", ".join(
        f"{_build_column_name(position)} AS {encode_sql_literal(str(name))}"
        for position, name in enumerate(frame.columns)
    )


def _build_projection(solved_frame: SolvedFrame) -> str:
    """Driven off ``SERIES_COLUMNS``, which is the contract the warehouse reads back on.
    Spelt out here, a column added or reordered there would leave this writer emitting
    the old shape, and parquet checks nothing at the handover.
    """
    expressions = {
        "component_type": encode_sql_literal(solved_frame.component_type),
        "component_name": "name",
        "attribute": encode_sql_literal(solved_frame.attribute),
        "timestep_index": _TIMESTEP_INDEX,
        "value": "coalesce(value, 'NaN'::DOUBLE)",
    }
    return ", ".join(f"{expressions[name]} AS {name}" for name in SERIES_COLUMNS)


def _build_indexed_frame(frame: DataFrame) -> DataFrame:
    """The frame with its snapshot position as a column, because a pandas index is not
    one and the long table is positional against the network's timesteps. Each other
    column is named for its position, as ``_build_named_columns`` reads it.

    A shallow copy, so the solved numbers are not copied and the solver's own frame keeps
    its columns. Do not reach for ``stack`` or a ``reset_index`` that mixes dtypes:
    both copy the frame and start building Python objects for the component names.
    """
    indexed = frame.copy(deep=False)
    indexed.columns = [_build_column_name(position) for position in range(len(frame.columns))]
    indexed.insert(0, _TIMESTEP_INDEX, np.arange(len(frame), dtype=np.int32))
    return indexed
