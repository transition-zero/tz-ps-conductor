"""The long table of numbers a solve hands over, as real parquet.

Real parquet because the warehouse reads it with DuckDB, so a stub table would test
nothing the warehouse actually runs.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from tz_ps_models import SERIES_COLUMNS, SeriesIdentity
from tz_ps_ports import StoredObject


def write_series_parquet(
    parquet: StoredObject, series: Mapping[SeriesIdentity, Sequence[float | None]]
) -> None:
    # Imported inside the body: this package is a pytest11 plugin and loads for every
    # suite in the workspace, including ones with no duckdb dependency at all.
    import duckdb
    from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS, SERIES_URL, StoredObjectFileSystem

    rows = _build_rows(series)
    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem(series=parquet))
        connection.execute(
            "CREATE TABLE held (component_type VARCHAR, component_name VARCHAR, "
            "attribute VARCHAR, timestep_index INTEGER, value DOUBLE)"
        )
        if rows:
            placeholders = ", ".join("?" * len(SERIES_COLUMNS))
            connection.executemany(f"INSERT INTO held VALUES ({placeholders})", rows)
        connection.execute(f"COPY (SELECT * FROM held) TO '{SERIES_URL}' ({PARQUET_COPY_OPTIONS})")


def _build_rows(series: Mapping[SeriesIdentity, Sequence[float | None]]) -> list[tuple[Any, ...]]:
    return [
        (*identity, index, value)
        for identity, values in series.items()
        for index, value in enumerate(values)
    ]
