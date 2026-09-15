"""Reading and writing the two objects one handover holds.

The handover's format is fixed: the topology is JSON and the series are parquet, whatever
the size of the network. That is the wire between the warehouse and the solver, and it is
not what the warehouse commits: ``DEFAULT_MAX_INLINE_SERIES_LENGTH`` still governs a short
series in a stored version.
"""

from __future__ import annotations

import json
from typing import Any

from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS, SERIES
from tz_ps_models import SERIES_COLUMNS
from tz_ps_ports import NetworkHandover

from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    Row,
    SeriesDataset,
    _column_declarations,
    _connected,
    _sql_literal,
    split_long_series,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits

HANDOVER_INLINE_LIMIT = 0
"""Every series leaves the document, whatever its length. ``_is_a_series`` answers False
for a constant and for a curve, so both stay where they are."""


def write_both_objects(
    handover: NetworkHandover,
    document: dict[str, Any],
    stored: SeriesDataset,
    limits: DuckdbLimits,
) -> None:
    """Put one stored version into ``handover`` as its two objects.

    ``document`` is the stored network document and ``stored`` is the parquet that same
    version owns. The series the document already keeps as parquet go straight from those
    partitions into the handover's object, so none of them becomes a Python object.

    A write through the handover filesystem commits when the stream closes, so a caller
    whose own work then raises must discard both objects itself.
    """
    split = split_long_series(document, HANDOVER_INLINE_LIMIT)
    _write_topology(handover, split.document)
    _write_series(handover, split.rows, stored, limits)


def read_topology(handover: NetworkHandover) -> dict[str, Any]:
    """The network document a solve wrote, holding its metadata, status, timesteps and
    statics."""
    with handover.open_topology_for_read() as stream:
        loaded: dict[str, Any] = json.loads(stream.read().decode("utf-8"))
    return loaded


def _write_topology(handover: NetworkHandover, document: dict[str, Any]) -> None:
    with handover.open_topology_for_write() as stream:
        stream.write(json.dumps(document, indent=2).encode("utf-8"))


def _write_series(
    handover: NetworkHandover, rows: list[Row], stored: SeriesDataset, limits: DuckdbLimits
) -> None:
    with _connected(limits, handover) as connection:
        connection.execute(f"CREATE TABLE series ({_column_declarations()})")
        if rows:
            connection.executemany(
                f"INSERT INTO series VALUES ({', '.join('?' * len(SERIES_COLUMNS))})", rows
            )
        connection.execute(
            f"COPY ({_every_series_in(stored)}) TO {_sql_literal(SERIES)} ({PARQUET_COPY_OPTIONS})"
        )


def _every_series_in(stored: SeriesDataset) -> str:
    """The rows the document held inline, plus the ones the version already keeps as
    parquet."""
    source = "SELECT * FROM series"
    if not stored.files():
        return source
    partitions = _sql_literal(f"{stored.location.as_posix()}/**/*.parquet")
    return (
        f"{source} UNION ALL BY NAME SELECT {', '.join(SERIES_COLUMNS)} "
        f"FROM read_parquet({partitions}, hive_partitioning=true)"
    )
