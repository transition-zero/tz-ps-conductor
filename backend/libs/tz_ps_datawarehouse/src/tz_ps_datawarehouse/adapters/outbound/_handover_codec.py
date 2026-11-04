"""Reading and writing the two objects one handover holds.

The handover's format is fixed: the topology is JSON and the series are parquet, whatever
the size of the network. That is the wire between the warehouse and the solver, and it is
not what the warehouse commits: ``DEFAULT_MAX_INLINE_SERIES_LENGTH`` still governs a short
series in a stored version.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS, SERIES_URL
from tz_ps_models import SERIES_COLUMNS, FloatArray, SeriesIdentity
from tz_ps_models.time_axis import find_resolution
from tz_ps_ports import NetworkHandover

from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    StoredSeries,
    build_version_to_write,
    open_series_connection,
)
from tz_ps_datawarehouse.adapters.outbound._series_view import SERIES_VIEW
from tz_ps_datawarehouse.adapters.outbound._sql import encode_sql_literal
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits

_RESOLUTION = "resolution"
_TIMESTEPS = "timesteps"

HANDOVER_INLINE_LIMIT = 0
"""Every series leaves the document, whatever its length. ``is_a_series`` answers False
for a constant and for a curve, so both stay where they are."""


def write_both_objects(
    handover: NetworkHandover,
    document: dict[str, Any],
    stored: StoredSeries,
    limits: DuckdbLimits,
) -> None:
    """Put one stored version into ``handover`` as its two objects.

    ``document`` is the stored network document and ``stored`` is the parquet that same
    version owns. The series the document already keeps as parquet go straight from those
    partitions into the handover's object, so none of them becomes a Python object.

    A write through the handover filesystem commits when the stream closes, so a caller
    whose own work then raises must discard both objects itself.
    """
    version_to_write = build_version_to_write(document, HANDOVER_INLINE_LIMIT)
    _write_topology(handover, _build_with_resolution(version_to_write.document))
    _write_series(handover, version_to_write.series_values, stored, limits)


def _build_with_resolution(document: dict[str, Any]) -> dict[str, Any]:
    """A solver is handed the resolution the network names, or the one its first gap gives
    when every label is a timestamp. The stored version keeps only the one it names."""
    if document.get(_RESOLUTION) is not None:
        return document
    inferred = find_resolution([str(label) for label in document.get(_TIMESTEPS) or ()])
    return document if inferred is None else {**document, _RESOLUTION: inferred}


def read_topology(handover: NetworkHandover) -> dict[str, Any]:
    with handover.open_topology_for_read() as stream:
        loaded: dict[str, Any] = json.loads(stream.read().decode("utf-8"))
    return loaded


def _write_topology(handover: NetworkHandover, document: dict[str, Any]) -> None:
    with handover.open_topology_for_write() as stream:
        stream.write(json.dumps(document, indent=2).encode("utf-8"))


def _write_series(
    handover: NetworkHandover,
    series_values: Mapping[SeriesIdentity, FloatArray],
    stored: StoredSeries,
    limits: DuckdbLimits,
) -> None:
    with open_series_connection(limits, series_values, handover.series) as connection:
        connection.execute(
            f"COPY ({_build_series_query(stored)}) "
            f"TO {encode_sql_literal(SERIES_URL)} ({PARQUET_COPY_OPTIONS})"
        )


def _build_series_query(stored: StoredSeries) -> str:
    source = f"SELECT * FROM {SERIES_VIEW}"
    if not stored.list_files():
        return source
    partitions = encode_sql_literal(f"{stored.location.as_posix()}/**/*.parquet")
    return (
        f"{source} UNION ALL BY NAME SELECT {', '.join(SERIES_COLUMNS)} "
        f"FROM read_parquet({partitions}, hive_partitioning=true)"
    )
