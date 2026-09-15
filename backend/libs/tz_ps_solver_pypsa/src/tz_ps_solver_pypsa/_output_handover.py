"""What a solve produced, written into the two objects of the output handover."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any

import numpy as np
from pandas import DataFrame
from tz_ps_duckdb_filesystem import SERIES
from tz_ps_models import SERIES_COLUMNS
from tz_ps_ports import ComputeLimits, NetworkHandover

from tz_ps_solver_pypsa._duckdb import connected, sql_literal
from tz_ps_solver_pypsa.statics import SolvedFrame, SolvedNetwork

if TYPE_CHECKING:
    import duckdb

_TIMESTEP_INDEX = "timestep_index"

_NO_ROWS = (
    "SELECT NULL::VARCHAR AS component_type, NULL::VARCHAR AS component_name, "
    "NULL::VARCHAR AS attribute, NULL::INTEGER AS timestep_index, NULL::DOUBLE AS value "
    "WHERE false"
)
"""A solve that produced no series still writes the object, because the warehouse groups
it to discover which series the handover holds and does not ask whether it is there."""


def write_output_handover(
    handover: NetworkHandover, solved: SolvedNetwork, limits: ComputeLimits | None
) -> None:
    _write_topology(handover, solved.document)
    with connected(handover, limits) as connection:
        _write_series(connection, solved.frames)


def _write_topology(handover: NetworkHandover, document: dict[str, Any]) -> None:
    with handover.open_topology_for_write() as stream:
        stream.write(json.dumps(document, indent=2).encode("utf-8"))


def _write_series(connection: duckdb.DuckDBPyConnection, frames: tuple[SolvedFrame, ...]) -> None:
    for position, solved_frame in enumerate(frames):
        connection.register(_registered_name(position), _indexed(solved_frame.frame))
    connection.execute(f"COPY ({_every_frame(frames)}) TO {sql_literal(SERIES)} (FORMAT PARQUET)")


def _every_frame(frames: tuple[SolvedFrame, ...]) -> str:
    """DuckDB reads each frame's numpy buffers where they are, so no solved number
    becomes a Python float. UNPIVOT does the wide-to-long turn in the engine."""
    if not frames:
        return _NO_ROWS
    return " UNION ALL BY NAME ".join(
        f"SELECT {_projection_of(solved_frame)} FROM (UNPIVOT {_registered_name(position)} "
        f"ON COLUMNS(* EXCLUDE ({_TIMESTEP_INDEX})) INTO NAME name VALUE value)"
        for position, solved_frame in enumerate(frames)
    )


def _registered_name(position: int) -> str:
    return f"frame_{position}"


def _projection_of(solved_frame: SolvedFrame) -> str:
    """Driven off ``SERIES_COLUMNS``, which is the contract the warehouse reads back on.
    Spelt out here, a column added or reordered there would leave this writer emitting
    the old shape, and parquet checks nothing at the handover.
    """
    expressions = {
        "component_type": sql_literal(solved_frame.component_type),
        "component_name": "name",
        "attribute": sql_literal(solved_frame.attribute),
        "timestep_index": _TIMESTEP_INDEX,
        "value": "value",
    }
    return ", ".join(f"{expressions[name]} AS {name}" for name in SERIES_COLUMNS)


def _indexed(frame: DataFrame) -> DataFrame:
    """The frame with its snapshot position as a column, because a pandas index is not
    one and the long table is positional against the network's timesteps.

    A shallow copy, so the solved numbers are not copied and pypsa's own frame does not
    grow a column. Do not reach for ``stack`` or a ``reset_index`` that mixes dtypes:
    both copy the frame and start building Python objects for the component names.
    """
    indexed = frame.copy(deep=False)
    indexed.insert(0, _TIMESTEP_INDEX, np.arange(len(frame), dtype=np.int32))
    return indexed
