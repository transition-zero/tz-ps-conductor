"""One formula answered as a streaming aggregate over the values this version holds.

The plan names two tables and this module binds them: the series a version keeps, whether
inline in its document or apart in parquet, and the measures a run wrote. DuckDB reads one
row group at a time, so none of a stored number becomes a Python object and the cost does
not grow with the network.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import TYPE_CHECKING, Any

from tz_ps_expression_sql import (
    MEASURES_TABLE,
    SERIES_TABLE,
    AggregatePlan,
    build_aggregate_statement,
    build_empty_measures_select,
)
from tz_ps_models import SeriesIdentity
from tz_ps_models.float_array import build_float_array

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
        connection.execute("SET preserve_insertion_order=false")
        _create_series_view(connection, document, stored)
        _create_measures_view(connection, plan, run_values)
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
    """A gap is a row whose value is NaN, and it stays in: the statement tells a series of
    nothing but gaps from a component that stores no series."""
    if not stored.list_files():
        return f"SELECT * FROM {_INLINE} WHERE false"
    pattern = f"{stored.location.as_posix()}/**/*.parquet"
    return (
        "SELECT component_type, component_name, attribute, timestep_index, value "
        f"FROM read_parquet({encode_sql_literal(pattern)}, hive_partitioning=true) "
        "WHERE timestep_index IS NOT NULL"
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
        (
            identity.component_type,
            identity.component_name,
            identity.attribute,
            step,
            _as_number(held),
        )
        for identity, values in _iterate_inline_series(document)
        for step, held in enumerate(build_float_array(values))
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


def _as_number(held: float) -> float | None:
    """``build_float_array`` has already read the strings a stored document spells a
    non-finite number with. A NaN is a gap, which the table carries as NULL; an infinity is
    a number the engine holds, so it stays."""
    return None if math.isnan(held) else float(held)


def _create_measures_view(
    connection: duckdb.DuckDBPyConnection, plan: AggregatePlan, run_values: Path | None
) -> None:
    """The rows are read where they sit, so a measure the formula does not name costs
    nothing. A version with no run values, and a formula that names no measure, both get
    the view with no rows: a formula naming a measure then holds no cell, as the engine's
    read of it would."""
    held = _build_measures_select(connection, plan, run_values)
    connection.execute(f"CREATE VIEW {MEASURES_TABLE} AS {held}")


def _build_measures_select(
    connection: duckdb.DuckDBPyConnection, plan: AggregatePlan, run_values: Path | None
) -> str:
    names = sorted({leaf.name for leaf in plan.stored if leaf.is_measure})
    if not names or run_values is None or not run_values.is_file():
        return build_empty_measures_select()
    literal = encode_sql_literal(run_values.as_posix())
    rows = (
        f"SELECT {_COMPONENT_TYPE}, component_name, {_NAME}, timestep_index, value "
        f"FROM read_parquet({literal}) "
        "WHERE kind = 'measure' AND value IS NOT NULL AND NOT isnan(value)"
    )
    if not _holds_a_ported_measure(connection, literal, names):
        return rows
    return (
        f"SELECT {_COMPONENT_TYPE}, component_name, {_NAME}, timestep_index, "
        f"sum(value) AS value FROM ({rows}) GROUP BY ALL"
    )


def _holds_a_ported_measure(
    connection: duckdb.DuckDBPyConnection, literal: str, names: Sequence[str]
) -> bool:
    """Whether any measure the plan names holds more than one row of one component and
    timestep, which a framework writes once for each bus a branch connects.

    Only the total row and the first timestep are read, because a framework writes a
    measure over time on the index of its own totals, so every timestep holds the same
    rows. Adding every row up instead would cost one group for each component and timestep
    of the network, which is the cost this path exists to avoid.
    """
    named = ", ".join(encode_sql_literal(name) for name in names)
    (found,) = connection.execute(
        f"SELECT count(*) FROM (SELECT {_COMPONENT_TYPE}, component_name, {_NAME}, "
        f"timestep_index FROM read_parquet({literal}) WHERE kind = 'measure' "
        f"AND {_NAME} IN ({named}) AND (timestep_index IS NULL OR timestep_index = 0) "
        "GROUP BY ALL HAVING count(*) > 1)"
    ).fetchone() or (0,)
    return bool(found)
