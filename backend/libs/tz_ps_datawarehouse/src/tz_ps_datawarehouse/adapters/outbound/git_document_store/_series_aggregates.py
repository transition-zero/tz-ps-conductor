"""Each aggregate of one stored version's input series, worked out where the values sit."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import numpy as np
from tz_ps_models import FloatArray, SeriesAggregate, SeriesIdentity
from tz_ps_models.float_array import build_float_array

from tz_ps_datawarehouse.adapters.outbound._series_arrays import (
    _IS_HELD,
    MisindexedSeries,
    MisindexedSeriesError,
    find_misindexed_series,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    IncompleteSeriesError,
    StoredSeries,
    _create_wanted_table,
    _open_connection,
    build_parameter_identity,
    is_a_series,
    is_held_apart,
    read_series_length,
)
from tz_ps_datawarehouse.adapters.outbound._sql import encode_sql_literal
from tz_ps_datawarehouse.adapters.outbound.git_document_store._selected_series import (
    SelectedDocument,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.warehouse import as_finite_aggregate

AggregatesBySeries = dict[SeriesIdentity, dict[SeriesAggregate, float | None]]

_PARAMETERS = "parameters"

_WANTED = "wanted_series"

_IDENTITY_COLUMNS = SeriesIdentity._fields

_CHECKS = ("count(*)", "min(timestep_index)", "max(timestep_index)")
"""The row count and the index bounds, which say whether the partitions hold the series
the document describes. They come after the aggregates, so a reader of a row indexes the
aggregates from the front and the checks from the back."""

_CHECK_COLUMNS = ", ".join(_CHECKS)

_SQL_BY_AGGREGATE = {
    SeriesAggregate.MEAN: "avg(value)",
    SeriesAggregate.MIN: "min(value)",
    SeriesAggregate.MAX: "max(value)",
}
"""DuckDB holds a NaN to be larger than every other value, so the minimum of a series
holding one is its smallest number, and the maximum is the NaN."""


def read_selected_aggregates(
    selected: SelectedDocument,
    stored: StoredSeries,
    aggregates: Sequence[SeriesAggregate],
    limits: DuckdbLimits,
) -> AggregatesBySeries:
    """``selected`` holds what ``build_selected_inputs`` answers for the stored document,
    and ``stored`` is the parquet that same version owns.

    A series the document holds inline is aggregated from the numbers already in it, and one
    held apart by DuckDB over the stored parquet, which makes a Python object of neither a
    stored number nor a copy of it.
    """
    if not aggregates:
        return {}
    found = _read_inline_aggregates(selected.selected, aggregates)
    found.update(_read_parquet_aggregates(selected, stored, aggregates, limits))
    return found


def _read_inline_aggregates(
    selected: dict[str, Any], aggregates: Sequence[SeriesAggregate]
) -> AggregatesBySeries:
    return {
        build_parameter_identity(parameter): _build_aggregates(
            build_float_array(parameter.get("values") or ()), aggregates
        )
        for parameter in _list_inline_series(selected)
    }


def _list_inline_series(selected: dict[str, Any]) -> list[dict[str, Any]]:
    return [
        parameter
        for parameter in selected.get(_PARAMETERS) or []
        if is_a_series(parameter) and not is_held_apart(parameter) and read_series_length(parameter)
    ]


def _build_aggregates(
    values: FloatArray, aggregates: Sequence[SeriesAggregate]
) -> dict[SeriesAggregate, float | None]:
    return {aggregate: _CALCULATE[aggregate](values) for aggregate in aggregates}


def _calculate_mean(values: FloatArray) -> float | None:
    return as_finite_aggregate(float(np.mean(values)))


def _calculate_minimum(values: FloatArray) -> float | None:
    """A NaN is the minimum only where every value is one, as it is to DuckDB."""
    if bool(np.isnan(values).all()):
        return None
    return as_finite_aggregate(float(np.nanmin(values)))


def _calculate_maximum(values: FloatArray) -> float | None:
    return as_finite_aggregate(float(np.max(values)))


_CALCULATE = {
    SeriesAggregate.MEAN: _calculate_mean,
    SeriesAggregate.MIN: _calculate_minimum,
    SeriesAggregate.MAX: _calculate_maximum,
}


def _read_parquet_aggregates(
    selected: SelectedDocument,
    stored: StoredSeries,
    aggregates: Sequence[SeriesAggregate],
    limits: DuckdbLimits,
) -> AggregatesBySeries:
    lengths = _build_parquet_lengths(selected.selected)
    if not lengths:
        return {}
    # A version whose partitions are gone still holds the series in its document, so the
    # validator sees no row for it and refuses, rather than leaving its aggregate out.
    found: Sequence[Sequence[Any]] = []
    files = stored.list_files_holding(list(lengths), selected.parquet_lengths)
    if files:
        with _open_connection(limits) as connection:
            _create_wanted_table(connection, list(lengths), _WANTED)
            found = connection.execute(_build_aggregate_query(stored, aggregates, files)).fetchall()
    _validate_rows(found, lengths, aggregates)
    return _parse_aggregate_rows(found, aggregates)


def _build_parquet_lengths(selected: dict[str, Any]) -> dict[SeriesIdentity, int]:
    """How many values the document says each series it sent to parquet holds, so the
    aggregate of a damaged partition is refused rather than answered."""
    return {
        build_parameter_identity(parameter): read_series_length(parameter)
        for parameter in selected.get(_PARAMETERS) or []
        if is_a_series(parameter) and is_held_apart(parameter)
    }


def _build_aggregate_query(
    stored: StoredSeries, aggregates: Sequence[SeriesAggregate], files: Sequence[Path]
) -> str:
    """One pass over the partitions holding the wanted series answers every aggregate
    asked for, and the row count and the index bounds that say whether those partitions
    are sound. ``files`` names them, because a directory can hold every partition of the
    version."""
    partitions = f"[{', '.join(encode_sql_literal(file.as_posix()) for file in files)}]"
    columns = ", ".join(_SQL_BY_AGGREGATE[aggregate] for aggregate in aggregates)
    identity = ", ".join(_IDENTITY_COLUMNS)
    return (
        f"SELECT {identity}, {columns}, {_CHECK_COLUMNS} "
        f"FROM read_parquet({partitions}, hive_partitioning=true) "
        f"SEMI JOIN {_WANTED} USING ({identity}) "
        f"WHERE {_IS_HELD} "
        "GROUP BY ALL"
    )


def _validate_rows(
    found: Sequence[Sequence[Any]],
    lengths: Mapping[SeriesIdentity, int],
    aggregates: Sequence[SeriesAggregate],
) -> None:
    """Raises MisindexedSeriesError for a series whose indexes are not ``0`` to
    ``count - 1`` once each, as a read of its values does, and IncompleteSeriesError where
    the partitions hold a different count than the document says. Each aggregate covers
    the series' whole length, so a damaged series has no aggregate to answer."""
    answered = {}
    misindexed: list[MisindexedSeries] = []
    for row in found:
        identity = SeriesIdentity(str(row[0]), str(row[1]), str(row[2]))
        length, lowest, highest = (int(number) for number in row[-len(_CHECKS) :])
        answered[identity] = length
        found_fault = find_misindexed_series(identity, length, lowest, highest)
        if found_fault is not None:
            misindexed.append(found_fault)
    if misindexed:
        raise MisindexedSeriesError(misindexed)
    for identity, expected in lengths.items():
        held = answered.get(identity, 0)
        if held != expected:
            raise IncompleteSeriesError(identity, expected, held)


def _parse_aggregate_rows(
    found: Sequence[Sequence[Any]], aggregates: Sequence[SeriesAggregate]
) -> AggregatesBySeries:
    return {
        SeriesIdentity(str(row[0]), str(row[1]), str(row[2])): {
            aggregate: as_finite_aggregate(row[len(_IDENTITY_COLUMNS) + position])
            for position, aggregate in enumerate(aggregates)
        }
        for row in found
    }
