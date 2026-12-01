"""One formula answered as a streaming aggregate over the values this version holds.

The plan names two tables and this module binds them: the series a version keeps, whether
inline in its document or apart in parquet, and the measures a run wrote. DuckDB reads one
row group at a time, so none of a stored number becomes a Python object and the cost does
not grow with the network.

Only what the plan reads is bound. A version holds every series of every component, and a
formula names a few of them, so binding the rest would cost a read that answers one number
more than the engine's whole grid.
"""

from __future__ import annotations

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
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
    parse_partition_pairs,
    read_series_length,
)
from tz_ps_datawarehouse.adapters.outbound._sql import encode_sql_literal
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits

if TYPE_CHECKING:
    import duckdb

_PARAMETERS = "parameters"

_COMPONENT_TYPE = "component_type"

_NAME = "name"

_BUS = "bus"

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
        _create_series_view(connection, plan, document, stored)
        shape = _read_measure_shape(connection, plan, run_values)
        _validate_measure_shape(plan, shape)
        _create_measures_view(connection, plan, run_values, shape)
        found = connection.execute(statement.sql, list(statement.parameters)).fetchall()
    return build_aggregate_answer(statement, found)


@dataclass(frozen=True)
class _MeasureShape:
    """What one pass over the measures a plan reads says about their rows."""

    is_ported: bool
    """A component holds a row for more than one bus, so its rows must be added up."""
    holds_a_total_alone: bool
    """A component holds a measure's total over the horizon and none of its rows over
    time. The engine repeats that total at every timestep and one aggregate reads no cell,
    so a read of it is refused."""
    repeats_a_timestep: bool
    """A component and bus hold more rows over time than the horizon has timesteps, so one
    timestep carries two. The engine adds those rows and one aggregate reads them apart,
    so a read of it is refused."""


class MisindexedMeasureError(ValueError):
    """Stored measure rows that are not one per component, bus and timestep.

    The engine's own read groups a component's rows and pads the timesteps it holds none
    at, so rows of this shape answer one number there and another here. Its own type, as
    ``MisindexedSeriesError`` is, so an adapter can report the file as corrupt.

    The check behind it is not complete, and cannot be without one group per component and
    timestep, which is the cost this path exists to avoid. It reads one group per component
    and bus, so it finds a repeated timestep only where the rows then outnumber the
    horizon. A file that repeats one timestep and leaves another out keeps the same count
    and passes.
    """


def holds_a_measure(plan: AggregatePlan) -> bool:
    return any(leaf.is_measure for leaf in plan.stored)


def build_wanted_partitions(
    plan: AggregatePlan, document: Mapping[str, Any]
) -> set[tuple[str, str]]:
    """The partitions the plan's series leaves read, in the document's own spellings, which
    is what names a stored partition. A formula that reads no series wants none."""
    named = _build_series_filter(plan)
    return {pair for pair in parse_partition_pairs(dict(document)) if _build_pair(*pair) in named}


def _build_series_filter(plan: AggregatePlan) -> dict[tuple[str, str], frozenset[str]]:
    """The components each series leaf reads, by the partition it reads them from. A leaf
    one division reads can match more components than the whole formula answers over, so
    each leaf's own list goes in."""
    held: dict[tuple[str, str], set[str]] = {}
    for leaf in plan.stored:
        if leaf.is_measure:
            continue
        pair = _build_pair(leaf.component_type, leaf.name)
        held.setdefault(pair, set()).update(leaf.components)
    return {pair: frozenset(names) for pair, names in held.items()}


def _build_pair(component_type: str, attribute: str) -> tuple[str, str]:
    """A formula can spell a component type in another case than the document does."""
    return component_type.strip().lower(), attribute


def _create_series_view(
    connection: duckdb.DuckDBPyConnection,
    plan: AggregatePlan,
    document: Mapping[str, Any],
    stored: StoredSeries,
) -> None:
    """A series this version keeps in its document is at most the inline limit long, so it
    travels into a table of its own and joins the parquet rows there."""
    _create_inline_table(connection, plan, document)
    parquet = _build_parquet_select(plan, document, stored)
    connection.execute(
        f"CREATE VIEW {SERIES_TABLE} AS SELECT * FROM {_INLINE} UNION ALL BY NAME {parquet}"
    )


def _build_parquet_select(
    plan: AggregatePlan, document: Mapping[str, Any], stored: StoredSeries
) -> str:
    """A gap is a row whose value is NaN, and it stays in: the statement tells a series of
    nothing but gaps from a component that stores no series. Naming the partitions lets
    DuckDB read only their files."""
    wanted = build_wanted_partitions(plan, document)
    if not wanted or not stored.list_files():
        return f"SELECT * FROM {_INLINE} WHERE false"
    pattern = f"{stored.location.as_posix()}/**/*.parquet"
    return (
        "SELECT component_type, component_name, attribute, timestep_index, value "
        f"FROM read_parquet({encode_sql_literal(pattern)}, hive_partitioning=true) "
        f"WHERE timestep_index IS NOT NULL AND ({_build_partition_filter(wanted)})"
    )


def _build_partition_filter(wanted: Collection[tuple[str, str]]) -> str:
    return " OR ".join(
        f"(component_type = {encode_sql_literal(kind)} "
        f"AND attribute = {encode_sql_literal(attribute)})"
        for kind, attribute in sorted(wanted)
    )


def _create_inline_table(
    connection: duckdb.DuckDBPyConnection, plan: AggregatePlan, document: Mapping[str, Any]
) -> None:
    connection.execute(
        f"CREATE TABLE {_INLINE} ({_SERIES_COLUMNS}, timestep_index INTEGER, value DOUBLE)"
    )
    for identity, values in _list_inline_series(plan, document):
        _write_inline_series(connection, identity, build_float_array(values))


def _write_inline_series(
    connection: duckdb.DuckDBPyConnection, identity: SeriesIdentity, values: Any
) -> None:
    """One statement for each series, binding that series' own numbers. No value becomes a
    Python object of its own, and one series bounds what this holds, where a row at a time
    held every value of the version at once.

    DuckDB reads a NaN in the array as NULL, which is the gap a series carries, and keeps
    an infinity as the number it is.
    """
    connection.execute(
        f"INSERT INTO {_INLINE} SELECT ?, ?, ?, "
        "CAST(unnest(range(len(held))) AS INTEGER), unnest(held) "
        "FROM (SELECT ?::DOUBLE[] AS held)",
        [identity.component_type, identity.component_name, identity.attribute, values],
    )


def _list_inline_series(
    plan: AggregatePlan, document: Mapping[str, Any]
) -> list[tuple[SeriesIdentity, Sequence[Any]]]:
    """A stored document keeps every series in one list beside its components, and each
    entry names the component it belongs to. One held apart carries a length and no
    values, and its numbers come from the parquet instead.

    Only the series a leaf reads travel, by attribute and by component, so a formula over
    two generators does not carry every generator's values.
    """
    named = _build_series_filter(plan)
    held = [
        (build_parameter_identity(parameter), parameter.get(_VALUES) or ())
        for parameter in document.get(_PARAMETERS) or ()
        if is_a_series(parameter) and not is_held_apart(parameter) and read_series_length(parameter)
    ]
    return [
        (identity, values)
        for identity, values in held
        if identity.component_name
        in named.get(_build_pair(identity.component_type, identity.attribute), frozenset())
    ]


def _validate_measure_shape(plan: AggregatePlan, shape: _MeasureShape) -> None:
    named = ", ".join(sorted({leaf.name for leaf in plan.stored if leaf.is_measure}))
    if shape.holds_a_total_alone:
        raise MisindexedMeasureError(
            f"a component holds the total of {named} and none of its rows over time"
        )
    if shape.repeats_a_timestep:
        raise MisindexedMeasureError(
            f"a component and bus hold more rows of {named} than the horizon has timesteps"
        )


def _read_measure_shape(
    connection: duckdb.DuckDBPyConnection, plan: AggregatePlan, run_values: Path | None
) -> _MeasureShape:
    """One pass over the rows the plan reads, grouped by component and bus.

    That is a few thousand groups, where a group per component and timestep would be one
    for every cell of the network, which is what this path exists not to hold.
    """
    read = _build_measure_filter(plan)
    if not read or run_values is None or not run_values.is_file():
        return _MeasureShape(is_ported=False, holds_a_total_alone=False, repeats_a_timestep=False)
    bus = _BUS if _holds_a_bus_column(connection, run_values) else f"NULL::VARCHAR AS {_BUS}"
    over_time = _build_over_time_filter(plan)
    found = connection.execute(
        f"WITH held AS (SELECT {_COMPONENT_TYPE}, component_name, {_NAME}, {bus}, timestep_index "
        f"FROM read_parquet({encode_sql_literal(run_values.as_posix())}) "
        f"WHERE kind = 'measure' AND ({read})), "
        f"per_bus AS (SELECT {_COMPONENT_TYPE}, component_name, {_NAME}, {_BUS}, "
        "count(timestep_index) AS over_time FROM held GROUP BY ALL), "
        f"per_component AS (SELECT {_COMPONENT_TYPE}, component_name, {_NAME}, "
        "count(*) AS buses, sum(over_time) AS over_time, max(over_time) AS widest "
        "FROM per_bus GROUP BY ALL) "
        "SELECT coalesce(max(buses) > 1, false), "
        f"coalesce(bool_or(over_time = 0 AND ({over_time})), false), "
        f"coalesce(max(widest) > {int(plan.timestep_count)}, false) FROM per_component"
    ).fetchone() or (False, False, False)
    return _MeasureShape(
        is_ported=bool(found[0]),
        holds_a_total_alone=bool(found[1]),
        repeats_a_timestep=bool(found[2]),
    )


def _build_over_time_filter(plan: AggregatePlan) -> str:
    """Which of the measures the plan reads vary over time. A measure that is one number
    over the horizon holds no row over time, and that is not a fault."""
    named = sorted({leaf.name for leaf in plan.stored if leaf.is_measure and leaf.is_over_time})
    if not named:
        return "false"
    return f"{_NAME} IN ({', '.join(encode_sql_literal(name) for name in named)})"


def _create_measures_view(
    connection: duckdb.DuckDBPyConnection,
    plan: AggregatePlan,
    run_values: Path | None,
    shape: _MeasureShape,
) -> None:
    """The rows are read where they sit, so a measure the formula does not name costs
    nothing. A version with no run values, and a formula that names no measure, both get
    the view with no rows: a formula naming a measure then holds no cell, as the engine's
    read of it would."""
    held = _build_measures_select(plan, run_values, shape)
    connection.execute(f"CREATE VIEW {MEASURES_TABLE} AS {held}")


def _build_measures_select(
    plan: AggregatePlan, run_values: Path | None, shape: _MeasureShape
) -> str:
    read = _build_measure_filter(plan)
    if not read or run_values is None or not run_values.is_file():
        return build_empty_measures_select()
    literal = encode_sql_literal(run_values.as_posix())
    rows = (
        f"SELECT {_COMPONENT_TYPE}, component_name, {_NAME}, timestep_index, value "
        f"FROM read_parquet({literal}) WHERE kind = 'measure' AND {read} "
        "AND value IS NOT NULL AND NOT isnan(value)"
    )
    if not shape.is_ported:
        return rows
    return (
        f"SELECT {_COMPONENT_TYPE}, component_name, {_NAME}, timestep_index, "
        f"sum(value) AS value FROM ({rows}) GROUP BY ALL"
    )


def _build_measure_filter(plan: AggregatePlan) -> str:
    """The measures the plan reads, by component type as well as by name. A measure of
    another type can hold a row for each bus it connects, and reading its rows in would
    make the adding below cost one group for every component and timestep of that type."""
    return " OR ".join(
        f"(lower({_COMPONENT_TYPE}) = lower({encode_sql_literal(leaf.component_type)}) "
        f"AND {_NAME} = {encode_sql_literal(leaf.name)})"
        for leaf in sorted(
            (leaf for leaf in plan.stored if leaf.is_measure),
            key=lambda leaf: (leaf.component_type, leaf.name),
        )
    )


def _holds_a_bus_column(connection: duckdb.DuckDBPyConnection, run_values: Path) -> bool:
    """A file written before the column existed holds no bus, so no measure of it is
    carried once for each port."""
    (found,) = connection.execute(
        "SELECT count(*) FROM parquet_schema(?) WHERE name = ?", [run_values.as_posix(), _BUS]
    ).fetchone() or (0,)
    return bool(found)
