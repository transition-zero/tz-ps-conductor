"""The values of many series, given to DuckDB in parts as one view of ``SERIES_COLUMNS``."""

from __future__ import annotations

from collections.abc import Iterator, Mapping, Sequence
from pathlib import Path
from typing import TYPE_CHECKING, Any
from urllib.parse import quote

import numpy as np
import numpy.typing as npt
from tz_ps_models import SERIES_COLUMNS, FloatArray, SeriesIdentity

from tz_ps_datawarehouse._sql import encode_sql_literal
from tz_ps_datawarehouse.adapters.outbound._series_files import GroupPlan, build_group_file_name

if TYPE_CHECKING:
    import duckdb

SERIES_VIEW = "series"

PART_VALUE_COUNT = 1_000_000
"""The values one statement gives DuckDB, so a write holds one part's copy of the values
and not a copy of them all."""

STORED_PARQUET_OPTIONS = "FORMAT PARQUET, COMPRESSION ZSTD, COMPRESSION_LEVEL 1"
"""How a version's series files are written. ZSTD at its lowest level is the codec, not
DuckDB's default Snappy: the git stage copies each file without compressing it, so its
time follows the bytes. A file written before this reads as it stands, because each
parquet file records its own codec."""

_IDENTITIES = "series_identities"
_NO_VALUES = "series_without_values"
_PART = "series_part"
_NAMES = "series_names"

_Columns = dict[str, npt.NDArray[Any]]


def create_series_view(
    connection: duckdb.DuckDBPyConnection,
    series_values: Mapping[SeriesIdentity, FloatArray],
    scratch: Path,
) -> None:
    """``SERIES_VIEW`` holds one row for each value of ``series_values``.

    Each part waits in a parquet file in ``scratch``, so DuckDB never holds every value at
    once. The view reads those files, so ``scratch`` must outlive each statement that reads
    the view. DuckDB reads a NaN in a numpy array as NULL, so each part carries a NaN flag
    and puts the NaN back.
    """
    identities = list(series_values)
    connection.execute(
        f"CREATE TABLE {_IDENTITIES} (series_id INTEGER, component_type VARCHAR, "
        "component_name VARCHAR, attribute VARCHAR)"
    )
    if identities:
        connection.register(_PART, _build_identity_columns(identities))
        connection.execute(f"INSERT INTO {_IDENTITIES} SELECT * FROM {_PART}")
        connection.unregister(_PART)
    part_count = 0
    for part in _iterate_parts([series_values[identity] for identity in identities]):
        _write_part(connection, part, scratch / f"part-{part_count}.parquet")
        part_count += 1
    source = _build_values_source(connection, scratch, part_count)
    connection.execute(
        f"CREATE VIEW {SERIES_VIEW} AS SELECT {', '.join(SERIES_COLUMNS)} "
        f"FROM {source} JOIN {_IDENTITIES} USING (series_id)"
    )


def write_partitions(
    connection: duckdb.DuckDBPyConnection,
    series_values: Mapping[SeriesIdentity, FloatArray],
    location: Path,
    group_plan: GroupPlan | None = None,
) -> None:
    """The layout ``PARTITION_BY (component_type, attribute)`` writes, with one file for each
    group of a partition's series: DuckDB's partitioned writer and its scratch pass take two
    thirds of a write's time.

    ``group_plan`` says which group each series goes in; without it every series of a
    partition goes in group 0.
    """
    for (component_type, attribute), identities in _build_series_by_partition(
        series_values
    ).items():
        folder = _build_partition_folder(location, component_type, attribute)
        count = group_plan.find_count((component_type, attribute)) if group_plan else 1
        for group, grouped in _build_series_by_group(identities, group_plan).items():
            _write_group(connection, grouped, series_values, folder, group, count)


def _build_series_by_group(
    identities: Sequence[SeriesIdentity], group_plan: GroupPlan | None
) -> dict[int, list[SeriesIdentity]]:
    grouped: dict[int, list[SeriesIdentity]] = {}
    for identity in identities:
        group = group_plan.find_group_or_zero(identity) if group_plan is not None else 0
        grouped.setdefault(group, []).append(identity)
    return grouped


def _build_series_by_partition(
    series_values: Mapping[SeriesIdentity, FloatArray],
) -> dict[tuple[str, str], list[SeriesIdentity]]:
    grouped: dict[tuple[str, str], list[SeriesIdentity]] = {}
    for identity in series_values:
        grouped.setdefault((identity.component_type, identity.attribute), []).append(identity)
    return grouped


def _build_partition_folder(location: Path, component_type: str, attribute: str) -> Path:
    """DuckDB's ``PARTITION_BY`` percent-encodes each value this way, and
    ``parse_partition_pair`` decodes it."""
    return (
        location
        / f"component_type={quote(component_type, safe='')}"
        / f"attribute={quote(attribute, safe='')}"
    )


def _write_group(
    connection: duckdb.DuckDBPyConnection,
    identities: Sequence[SeriesIdentity],
    series_values: Mapping[SeriesIdentity, FloatArray],
    folder: Path,
    group: int,
    count: int,
) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    names = {
        "series_id": np.arange(len(identities), dtype=np.int32),
        "component_name": np.array(
            [identity.component_name for identity in identities], dtype=object
        ),
    }
    connection.register(_NAMES, names)
    parts = _iterate_parts([series_values[identity] for identity in identities])
    for number, part in enumerate(parts):
        _write_named_part(connection, part, folder / build_group_file_name(group, count, number))
    connection.unregister(_NAMES)


def _write_named_part(connection: duckdb.DuckDBPyConnection, part: _Columns, file: Path) -> None:
    connection.register(_PART, part)
    connection.execute(
        f"COPY (SELECT {_NAMES}.component_name, {_PART}.timestep_index, "
        f"CASE WHEN {_PART}.is_nan THEN 'NaN'::DOUBLE ELSE {_PART}.value END AS value "
        f"FROM {_PART} JOIN {_NAMES} USING (series_id)) "
        f"TO {encode_sql_literal(file.as_posix())} ({STORED_PARQUET_OPTIONS})"
    )
    connection.unregister(_PART)


def _write_part(connection: duckdb.DuckDBPyConnection, part: _Columns, file: Path) -> None:
    connection.register(_PART, part)
    connection.execute(
        "COPY (SELECT series_id, timestep_index, "
        f"CASE WHEN is_nan THEN 'NaN'::DOUBLE ELSE value END AS value FROM {_PART}) "
        f"TO {encode_sql_literal(file.as_posix())} (FORMAT PARQUET)"
    )
    connection.unregister(_PART)


def _build_values_source(
    connection: duckdb.DuckDBPyConnection, scratch: Path, part_count: int
) -> str:
    """``read_parquet`` refuses a pattern no file matches, so no part reads an empty table."""
    if part_count:
        return f"read_parquet({encode_sql_literal((scratch / 'part-*.parquet').as_posix())})"
    connection.execute(
        f"CREATE TABLE {_NO_VALUES} (series_id INTEGER, timestep_index INTEGER, value DOUBLE)"
    )
    return _NO_VALUES


def _build_identity_columns(identities: Sequence[SeriesIdentity]) -> _Columns:
    columns: _Columns = {"series_id": np.arange(len(identities), dtype=np.int32)}
    for position, name in enumerate(SeriesIdentity._fields):
        columns[name] = np.array([identity[position] for identity in identities], dtype=object)
    return columns


def _iterate_parts(arrays: Sequence[FloatArray]) -> Iterator[_Columns]:
    """Each part covers the next ``PART_VALUE_COUNT`` values of ``arrays`` laid end to end."""
    starts = np.concatenate(([0], np.cumsum([values.size for values in arrays], dtype=np.int64)))
    total = int(starts[-1])
    for low in range(0, total, PART_VALUE_COUNT):
        yield _build_part(arrays, starts, low, min(low + PART_VALUE_COUNT, total))


def _build_part(
    arrays: Sequence[FloatArray], starts: npt.NDArray[np.int64], low: int, high: int
) -> _Columns:
    first = int(np.searchsorted(starts, low, side="right")) - 1
    after_last = int(np.searchsorted(starts, high, side="left"))
    pieces = [
        arrays[series][max(low - int(starts[series]), 0) : high - int(starts[series])]
        for series in range(first, after_last)
    ]
    values = np.concatenate(pieces)
    counts = [piece.size for piece in pieces]
    series_id = np.repeat(np.arange(first, after_last, dtype=np.int32), counts)
    timestep_index = np.arange(low, high, dtype=np.int64) - starts[series_id]
    return {
        "series_id": series_id,
        "timestep_index": timestep_index.astype(np.int32),
        "value": values,
        "is_nan": np.isnan(values),
    }
