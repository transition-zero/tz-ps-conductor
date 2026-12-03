"""One plan answered over rows a caller holds, rather than over the rows a version stores.

A network a solve handed over holds no stored version, so no backend can answer a plan for
it. The caller gives the rows of the two tables the plan names, and the same statement
answers them, so a formula gives one number whether its network is saved or not.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from tz_ps_expression_sql import (
    MEASURES_TABLE,
    SERIES_TABLE,
    AggregatePlan,
    build_aggregate_statement,
    build_empty_measures_select,
    build_empty_series_select,
)

from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.warehouse import AggregateCell

if TYPE_CHECKING:
    import duckdb
    import numpy.typing as npt

ValueColumns = Mapping[str, "npt.NDArray[Any]"]
"""One array per column of a table the plan reads, every array of one length."""

_SERIES = "held_series"

_OVER_TIME = "held_measures_over_time"

_TOTALS = "held_measure_totals"

_MEASURE_COLUMNS = "component_type, component_name, name"


@dataclass(frozen=True)
class ExpressionRows:
    """The rows a plan reads, held by the caller rather than stored.

    ``series`` carries the columns of ``SERIES_TABLE`` and ``measures_over_time`` those of
    ``MEASURES_TABLE``. ``measure_totals`` carries the same columns but
    ``timestep_index``, which the one row per component of a total over the horizon
    answers as null. None is a table the plan reads nothing from.
    """

    series: ValueColumns | None = None
    measures_over_time: ValueColumns | None = None
    measure_totals: ValueColumns | None = None


def read_rows_aggregate(
    plan: AggregatePlan, rows: ExpressionRows, limits: DuckdbLimits
) -> tuple[AggregateCell, ...]:
    """Raises DivisionByZeroError where a division met a zero divisor, and
    AggregateOutOfMemoryError where the join outgrew ``limits``, as a backend's read of a
    stored version does.
    """
    from tz_ps_datawarehouse.adapters.outbound._expression_answer import (
        build_aggregate_answer,
        read_aggregate_rows,
        validate_no_zero_divisor,
    )
    from tz_ps_datawarehouse.adapters.outbound._series_codec import _open_connection

    statement = build_aggregate_statement(plan)
    with _open_connection(limits) as connection:
        _create_views(connection, rows)
        found = read_aggregate_rows(connection, statement)
    answer = build_aggregate_answer(statement, found)
    validate_no_zero_divisor(plan, answer)
    return answer.cells


def _create_views(connection: duckdb.DuckDBPyConnection, rows: ExpressionRows) -> None:
    series = _build_series_select(connection, rows.series)
    connection.execute(f"CREATE VIEW {SERIES_TABLE} AS {series}")
    measures = _build_measures_select(connection, rows)
    connection.execute(f"CREATE VIEW {MEASURES_TABLE} AS {measures}")


def _build_series_select(connection: duckdb.DuckDBPyConnection, series: ValueColumns | None) -> str:
    if series is None:
        return build_empty_series_select()
    connection.register(_SERIES, dict(series))
    return f"SELECT * FROM {_SERIES}"


def _build_measures_select(connection: duckdb.DuckDBPyConnection, rows: ExpressionRows) -> str:
    parts = []
    if rows.measures_over_time is not None:
        connection.register(_OVER_TIME, dict(rows.measures_over_time))
        parts.append(f"SELECT * FROM {_OVER_TIME}")
    if rows.measure_totals is not None:
        connection.register(_TOTALS, dict(rows.measure_totals))
        parts.append(
            f"SELECT {_MEASURE_COLUMNS}, NULL::INTEGER AS timestep_index, value FROM {_TOTALS}"
        )
    if not parts:
        return build_empty_measures_select()
    return " UNION ALL BY NAME ".join(parts)
