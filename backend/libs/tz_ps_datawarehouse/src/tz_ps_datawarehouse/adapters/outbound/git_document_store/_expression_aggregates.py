"""One formula answered as a streaming aggregate over the values this version holds.

The plan names two tables and this module binds them: the series a version keeps, whether
inline in its document or apart in parquet, and the measures a run wrote. DuckDB reads one
row group at a time, so none of a stored number becomes a Python object and the cost does
not grow with the network.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import TYPE_CHECKING, Any

from tz_ps_expression_sql import (
    MEASURES_TABLE,
    SERIES_TABLE,
    AggregatePlan,
    build_aggregate_statement,
)
from tz_ps_models import SeriesIdentity

from tz_ps_datawarehouse.adapters.outbound._expression_answer import (
    AggregateAnswer,
    build_aggregate_answer,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    StoredSeries,
    _open_connection,
    build_parameter_identity,
    is_a_series,
    is_held_apart,
    read_series_length,
)
from tz_ps_datawarehouse.adapters.outbound._sql import encode_sql_literal
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits

if TYPE_CHECKING:
    import duckdb

_PARAMETERS = "parameters"

_COMPONENT_TYPE = "component_type"

_NAME = "name"

_INLINE = "inline_series"

_VALUES = "values"

_SERIES_COLUMNS = "component_type VARCHAR, component_name VARCHAR, attribute VARCHAR"


def read_expression_aggregate(
    plan: AggregatePlan,
    document: Mapping[str, Any],
    stored: StoredSeries,
    run_values: Path | None,
    limits: DuckdbLimits,
) -> AggregateAnswer:
    statement = build_aggregate_statement(plan)
    with _open_connection(limits) as connection:
        _create_series_view(connection, document, stored)
        _create_measures_view(connection, run_values)
        found = connection.execute(statement.sql, list(statement.parameters)).fetchall()
    return build_aggregate_answer(statement, found)


def _create_series_view(
    connection: duckdb.DuckDBPyConnection, document: Mapping[str, Any], stored: StoredSeries
) -> None:
    """A series this version keeps in its document is at most the inline limit long, so it
    travels into a table of its own and joins the parquet rows there."""
    _create_inline_table(connection, document)
    parquet = _build_parquet_select(stored)
    connection.execute(
        f"CREATE VIEW {SERIES_TABLE} AS SELECT * FROM {_INLINE} UNION ALL BY NAME {parquet}"
    )


def _build_parquet_select(stored: StoredSeries) -> str:
    if not stored.list_files():
        return f"SELECT * FROM {_INLINE} WHERE false"
    pattern = f"{stored.location.as_posix()}/**/*.parquet"
    return (
        "SELECT component_type, component_name, attribute, timestep_index, value "
        f"FROM read_parquet({encode_sql_literal(pattern)}, hive_partitioning=true) "
        "WHERE value IS NOT NULL AND timestep_index IS NOT NULL AND NOT isnan(value)"
    )


def _create_inline_table(
    connection: duckdb.DuckDBPyConnection, document: Mapping[str, Any]
) -> None:
    connection.execute(
        f"CREATE TABLE {_INLINE} ({_SERIES_COLUMNS}, timestep_index INTEGER, value DOUBLE)"
    )
    rows = list(_iterate_inline_rows(document))
    if rows:
        connection.executemany(f"INSERT INTO {_INLINE} VALUES (?, ?, ?, ?, ?)", rows)


def _iterate_inline_rows(document: Mapping[str, Any]) -> list[tuple[Any, ...]]:
    return [
        (identity.component_type, identity.component_name, identity.attribute, step, found)
        for identity, values in _iterate_inline_series(document)
        for step, held in enumerate(values)
        if (found := _as_number(held)) is not None
    ]


def _iterate_inline_series(
    document: Mapping[str, Any],
) -> list[tuple[SeriesIdentity, Sequence[Any]]]:
    """A stored document keeps every series in one list beside its components, and each
    entry names the component it belongs to. One held apart carries a length and no
    values, and its numbers come from the parquet instead."""
    return [
        (build_parameter_identity(parameter), parameter.get(_VALUES) or ())
        for parameter in document.get(_PARAMETERS) or ()
        if is_a_series(parameter) and not is_held_apart(parameter) and read_series_length(parameter)
    ]


def _as_number(held: object) -> float | None:
    """A stored document spells a non-finite number as a string, and the engine holds
    none of them, so each reads as absent."""
    if isinstance(held, bool) or not isinstance(held, (int, float)):
        return None
    return float(held)


def _create_measures_view(connection: duckdb.DuckDBPyConnection, run_values: Path | None) -> None:
    """A version with no run values holds no measure, so the table is there and empty: a
    formula that names one then holds no cell, as the engine's read of it would."""
    connection.execute(
        f"CREATE TABLE {MEASURES_TABLE} ({_COMPONENT_TYPE} VARCHAR, component_name VARCHAR, "
        f"{_NAME} VARCHAR, timestep_index INTEGER, value DOUBLE)"
    )
    if run_values is None or not run_values.is_file():
        return
    literal = encode_sql_literal(run_values.as_posix())
    connection.execute(
        f"INSERT INTO {MEASURES_TABLE} SELECT {_COMPONENT_TYPE}, component_name, {_NAME}, "
        f"timestep_index, value FROM read_parquet({literal}) "
        "WHERE kind = 'measure' AND value IS NOT NULL AND NOT isnan(value)"
    )
