"""Each aggregate of one stored version's input series, worked out where the values sit."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

import numpy as np
from tz_ps_models import FloatArray, SeriesAggregate, SeriesIdentity
from tz_ps_models.float_array import build_float_array

from tz_ps_datawarehouse.adapters.outbound._series_arrays import _IS_HELD
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    StoredSeries,
    _create_wanted_table,
    _open_connection,
    build_parameter_identity,
    is_a_series,
    is_held_apart,
    list_parquet_series,
    read_series_length,
)
from tz_ps_datawarehouse.adapters.outbound._sql import encode_sql_literal
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.warehouse import as_finite_aggregate

AggregatesBySeries = dict[SeriesIdentity, dict[SeriesAggregate, float | None]]

_PARAMETERS = "parameters"

_WANTED = "wanted_series"

_IDENTITY_COLUMNS = SeriesIdentity._fields

_SQL_BY_AGGREGATE = {
    SeriesAggregate.MEAN: "avg(value)",
    SeriesAggregate.MIN: "min(value)",
    SeriesAggregate.MAX: "max(value)",
}
"""DuckDB holds a NaN to be larger than every other value, so the minimum of a series
holding one is its smallest number, and the maximum is the NaN."""


def read_selected_aggregates(
    selected: dict[str, Any],
    stored: StoredSeries,
    aggregates: Sequence[SeriesAggregate],
    limits: DuckdbLimits,
) -> AggregatesBySeries:
    """``selected`` is what ``build_selected_inputs`` answers for the stored document, and
    ``stored`` the parquet that same version owns.

    A series the document holds inline is aggregated from the numbers already in it, and one
    held apart by DuckDB over the stored parquet, which makes a Python object of neither a
    stored number nor a copy of it.
    """
    if not aggregates:
        return {}
    found = _read_inline_aggregates(selected, aggregates)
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
    selected: dict[str, Any],
    stored: StoredSeries,
    aggregates: Sequence[SeriesAggregate],
    limits: DuckdbLimits,
) -> AggregatesBySeries:
    identities = list_parquet_series(selected)
    if not identities or not stored.list_files():
        return {}
    with _open_connection(limits) as connection:
        _create_wanted_table(connection, identities, _WANTED)
        found = connection.execute(_build_aggregate_query(stored, aggregates)).fetchall()
    return _parse_aggregate_rows(found, aggregates)


def _build_aggregate_query(stored: StoredSeries, aggregates: Sequence[SeriesAggregate]) -> str:
    """One pass over the version's partitions answers every aggregate asked for."""
    pattern = f"{stored.location.as_posix()}/**/*.parquet"
    columns = ", ".join(_SQL_BY_AGGREGATE[aggregate] for aggregate in aggregates)
    identity = ", ".join(_IDENTITY_COLUMNS)
    return (
        f"SELECT {identity}, {columns} "
        f"FROM read_parquet({encode_sql_literal(pattern)}, hive_partitioning=true) "
        f"SEMI JOIN {_WANTED} USING ({identity}) "
        f"WHERE {_IS_HELD} "
        "GROUP BY ALL"
    )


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
