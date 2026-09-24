"""The output handover a solve writes, without running one.

A fake solver in any suite writes through this, so the shape of what a solver leaves
behind is stated once. The parquet is real parquet, because the warehouse authors a
version by reading it.
"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from typing import Any

from tz_ps_models import SERIES_COLUMNS, NetworkStatus
from tz_ps_ports import NetworkHandover

SeriesKey = tuple[str, str, str]
"""Component type, component name and attribute: the identity of one solved series."""


def write_solved_handover(
    handover: NetworkHandover,
    *,
    status: NetworkStatus = NetworkStatus.SUCCEEDED,
    metadata: dict[str, Any] | None = None,
    timesteps: tuple[str, ...] = (),
    statics: list[dict[str, Any]] | None = None,
    series: Mapping[SeriesKey, Sequence[float]] | None = None,
) -> NetworkHandover:
    """Write both objects of ``handover`` and answer it, the way ``Solver.solve`` does."""
    _write_topology(handover, status, metadata or {}, timesteps, statics or [])
    _write_series(handover, _build_rows(series or {}))
    return handover


def _build_rows(series: Mapping[SeriesKey, Sequence[float]]) -> list[tuple[Any, ...]]:
    return [
        (*identity, index, value)
        for identity, values in series.items()
        for index, value in enumerate(values)
    ]


def _write_topology(
    handover: NetworkHandover,
    status: NetworkStatus,
    metadata: dict[str, Any],
    timesteps: tuple[str, ...],
    statics: list[dict[str, Any]],
) -> None:
    document = {
        "status": status.value,
        "metadata": metadata,
        "timesteps": list(timesteps),
        "parameters": statics,
    }
    with handover.open_topology_for_write() as stream:
        stream.write(json.dumps(document).encode("utf-8"))


def _write_series(handover: NetworkHandover, rows: list[tuple[Any, ...]]) -> None:
    # Imported inside the body: this package is a pytest11 plugin and loads for every
    # suite in the workspace, including ones with no duckdb dependency at all.
    import duckdb
    from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS, SERIES, HandoverFileSystem

    with duckdb.connect() as connection:
        connection.register_filesystem(HandoverFileSystem(handover))
        connection.execute(
            "CREATE TABLE solved (component_type VARCHAR, component_name VARCHAR, "
            "attribute VARCHAR, timestep_index INTEGER, value DOUBLE)"
        )
        if rows:
            placeholders = ", ".join("?" * len(SERIES_COLUMNS))
            connection.executemany(f"INSERT INTO solved VALUES ({placeholders})", rows)
        connection.execute(f"COPY (SELECT * FROM solved) TO '{SERIES}' ({PARQUET_COPY_OPTIONS})")
