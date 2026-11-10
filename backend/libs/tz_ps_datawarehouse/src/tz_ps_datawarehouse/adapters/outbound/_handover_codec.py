"""Reading and writing the objects one handover holds.

The handover's format is fixed: the topology is JSON and the series are parquet, whatever
the size of the network. That is the wire between the warehouse and the solver, and it is
not what the warehouse commits: ``DEFAULT_MAX_INLINE_SERIES_LENGTH`` still governs a short
series in a stored version.
"""

from __future__ import annotations

import json
import shutil
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS, SERIES_URL, build_url
from tz_ps_models import SERIES_COLUMNS, FloatArray, NetworkModel, SeriesIdentity
from tz_ps_models.values import MetadataValue
from tz_ps_ports import NetworkHandover, ObjectNotFoundError, StoredObject

from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    _WANTED_FROM_THE_PREVIOUS_VERSION,
    _WANTED_FROM_THE_UPDATE,
    ParquetSeriesReader,
    StoredSeries,
    VersionToWrite,
    _build_update_rows_query,
    _create_wanted_table,
    build_version_to_write,
    list_parquet_series,
    open_series_connection,
    parse_stored_network,
)
from tz_ps_datawarehouse.adapters.outbound._series_view import SERIES_VIEW
from tz_ps_datawarehouse.adapters.outbound._sql import encode_sql_literal
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits

HANDOVER_INLINE_LIMIT = 0
"""Every series leaves the document, whatever its length. ``is_a_series`` answers False
for a constant and for a curve, so both stay where they are."""

_PARENT_SERIES = "parent-series"

_SOLVED_SERIES = "solved-series"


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
    _write_topology(handover, version_to_write.document)
    _write_series(handover, version_to_write.series_values, stored, limits)


def write_network_into_handover(
    network: NetworkModel, handover: NetworkHandover, limits: DuckdbLimits
) -> None:
    version = build_version_to_write(
        network.serialize_with_series_lengths(),
        HANDOVER_INLINE_LIMIT,
        dict(network.iterate_series_values()),
    )
    try:
        _write_topology(handover, version.document)
        _write_series_values(handover, version.series_values, limits)
    except Exception:
        # The write commits when its stream closes, so what it left behind reads as a
        # whole object.
        handover.discard()
        raise


def read_network_from_handover(handover: NetworkHandover, limits: DuckdbLimits) -> NetworkModel:
    document = read_topology(handover)
    reader = ParquetSeriesReader(handover.series, limits)
    return parse_stored_network(document, reader.read_values(list_parquet_series(document)))


def write_version_into_handover(
    parent: NetworkHandover, version: VersionToWrite, target: NetworkHandover, limits: DuckdbLimits
) -> None:
    """``version`` is built from ``parent``'s document with ``HANDOVER_INLINE_LIMIT``, so
    each series it keeps from the previous version is read from ``parent``'s parquet."""
    try:
        _write_topology(target, version.document)
        _write_merged_series(parent, version, target, limits)
    except Exception:
        # The write commits when its stream closes, so what it left behind reads as a
        # whole object.
        target.discard()
        raise


def write_run_values_into_handover(source: StoredObject | None, target: NetworkHandover) -> None:
    """A copy of ``source`` where ``target`` names run values, or no run values where
    ``source`` holds none. A copy that fails discards every object of ``target``."""
    destination = target.run_values
    if destination is None:
        return
    try:
        if not _copy_object(source, destination):
            destination.discard()
    except Exception:
        target.discard()
        raise


def _copy_object(source: StoredObject | None, destination: StoredObject) -> bool:
    """Whether ``source`` held an object, which ``destination`` then holds too."""
    if source is None:
        return False
    try:
        stream = source.open_for_read()
    except ObjectNotFoundError:
        return False
    with stream, destination.open_for_write() as written:
        shutil.copyfileobj(stream, written)
    return True


def _write_merged_series(
    parent: NetworkHandover, version: VersionToWrite, target: NetworkHandover, limits: DuckdbLimits
) -> None:
    sources = _list_merged_sources(parent, version)
    named = {source.name: source.parquet for source in sources}
    with open_series_connection(limits, version.series_values, target.series, named) as connection:
        for source in sources:
            _create_wanted_table(connection, source.series, source.table)
        connection.execute(_build_merge_query(sources))


@dataclass(frozen=True)
class _MergedSource:
    """One parquet object the merge copies series from, and the table that names them."""

    name: str
    parquet: StoredObject
    series: Sequence[SeriesIdentity]
    table: str


def _list_merged_sources(parent: NetworkHandover, version: VersionToWrite) -> list[_MergedSource]:
    kept = version.series_to_copy_from_previous_version
    sources = [
        _MergedSource(_PARENT_SERIES, parent.series, kept, _WANTED_FROM_THE_PREVIOUS_VERSION)
    ]
    solved = version.series_to_copy_from_update
    if solved is not None:
        sources.append(
            _MergedSource(_SOLVED_SERIES, solved.parquet, solved.series, _WANTED_FROM_THE_UPDATE)
        )
    return [source for source in sources if source.series]


def _build_merge_query(sources: Sequence[_MergedSource]) -> str:
    """Names the view ``open_series_connection`` makes and the tables
    ``_create_wanted_table`` creates."""
    copies = [_build_update_rows_query(source.table, build_url(source.name)) for source in sources]
    rows = " UNION ALL BY NAME ".join([f"SELECT * FROM {SERIES_VIEW}", *copies])
    return f"COPY ({rows}) TO {encode_sql_literal(SERIES_URL)} ({PARQUET_COPY_OPTIONS})"


def read_topology(handover: NetworkHandover) -> dict[str, Any]:
    with handover.open_topology_for_read() as stream:
        loaded: dict[str, Any] = json.loads(stream.read().decode("utf-8"))
    return loaded


def write_metadata_entry(handover: NetworkHandover, name: str, value: MetadataValue) -> None:
    document = read_topology(handover)
    document["metadata"] = {**(document.get("metadata") or {}), name: value}
    _write_topology(handover, document)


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


def _write_series_values(
    handover: NetworkHandover,
    series_values: Mapping[SeriesIdentity, FloatArray],
    limits: DuckdbLimits,
) -> None:
    with open_series_connection(limits, series_values, handover.series) as connection:
        connection.execute(
            f"COPY (SELECT * FROM {SERIES_VIEW}) TO {encode_sql_literal(SERIES_URL)} "
            f"({PARQUET_COPY_OPTIONS})"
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
