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
from tz_ps_datawarehouse.errors import MisindexedMeasureError

if TYPE_CHECKING:
    import duckdb

_PARAMETERS = "parameters"

_COMPONENT_TYPE = "component_type"

_NAME = "name"

_BUS = "bus"

_INLINE = "inline_series"

_VALUES = "values"

_SERIES_COLUMNS = "component_type VARCHAR, component_name VARCHAR, attribute VARCHAR"

_KEYS = "expression_measure_keys"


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
        _create_measure_keys(connection, plan)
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
    """A component and bus hold two rows of one timestep, or two totals. The engine adds
    those rows, and one aggregate reads them apart unless it is already adding a
    component's ports up, so a read is refused only where it is not."""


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


def _create_measure_keys(connection: duckdb.DuckDBPyConnection, plan: AggregatePlan) -> None:
    """One row per measure and component a leaf of the plan reads, which both the shape
    check and the measures view join.

    A join rather than a list each row is tested against: the test runs for every row of
    the file, which measured 5.46 seconds at 8,000 components against 0.032 for the join.
    The keys carry the measure as well as the component, because two leaves of one formula
    can select different components, and a row neither of them reads must not be checked
    or added up.
    """
    connection.execute(
        f"CREATE TABLE {_KEYS} ({_COMPONENT_TYPE} VARCHAR, {_NAME} VARCHAR, component_name VARCHAR)"
    )
    held = [
        (leaf.component_type.strip().lower(), leaf.name, name)
        for leaf in plan.stored
        if leaf.is_measure
        for name in leaf.components
    ]
    if not held:
        return
    connection.execute(
        f"INSERT INTO {_KEYS} SELECT unnest(?::VARCHAR[]), unnest(?::VARCHAR[]), "
        "unnest(?::VARCHAR[])",
        [list(column) for column in zip(*held, strict=True)],
    )


def _build_measure_rows(run_values: Path, bus: str) -> str:
    """Every row of the file that a leaf of the plan reads, by measure and component."""
    return (
        f"SELECT held.{_COMPONENT_TYPE}, held.component_name, held.{_NAME}, {bus}, "
        "held.timestep_index, held.value "
        f"FROM read_parquet({encode_sql_literal(run_values.as_posix())}) AS held "
        f"JOIN {_KEYS} AS keys ON lower(held.{_COMPONENT_TYPE}) = keys.{_COMPONENT_TYPE} "
        f"AND held.{_NAME} = keys.{_NAME} AND held.component_name = keys.component_name "
        "WHERE held.kind = 'measure'"
    )


def _validate_measure_shape(plan: AggregatePlan, shape: _MeasureShape) -> None:
    named = ", ".join(sorted({leaf.name for leaf in plan.stored if leaf.is_measure}))
    if shape.holds_a_total_alone:
        raise MisindexedMeasureError(
            f"a component holds the total of {named} and none of its rows over time"
        )
    if shape.repeats_a_timestep and not shape.is_ported:
        raise MisindexedMeasureError(
            f"a component and bus hold more than one row of {named} at one timestep"
        )


def _read_measure_shape(
    connection: duckdb.DuckDBPyConnection, plan: AggregatePlan, run_values: Path | None
) -> _MeasureShape:
    """One pass over the rows the plan reads, grouped by component and bus.

    That is a few thousand groups, where a group per component and timestep would be one
    for every cell of the network, which is what this path exists not to hold.
    """
    if run_values is None or not run_values.is_file() or not holds_a_measure(plan):
        return _MeasureShape(is_ported=False, holds_a_total_alone=False, repeats_a_timestep=False)
    bus = f"held.{_BUS}" if _holds_a_bus_column(connection, run_values) else f"NULL AS {_BUS}"
    named = f"{_COMPONENT_TYPE}, component_name, {_NAME}"
    inside = _build_in_horizon(plan)
    found = connection.execute(
        f"WITH rows AS ({_build_measure_rows(run_values, bus)}), "
        f"per_bus AS (SELECT {named}, {_BUS}, "
        "count(timestep_index) AS over_time, "
        f"count(timestep_index) FILTER (WHERE {inside}) AS inside, "
        "count(*) FILTER (WHERE timestep_index IS NULL) AS totals, "
        f"{_build_counted_timesteps(plan, inside)} AS timesteps FROM rows GROUP BY ALL), "
        f"per_component AS (SELECT {named}, count(*) AS buses, sum(over_time) AS over_time, "
        "max(totals) AS totals, max(inside - timesteps) AS repeated "
        "FROM per_bus GROUP BY ALL) "
        "SELECT coalesce(max(buses) > 1, false), "
        f"coalesce(bool_or(over_time = 0 AND ({_build_over_time_filter(plan)})), false), "
        "coalesce(max(repeated) > 0 OR max(totals) > 1, false) FROM per_component"
    ).fetchone() or (False, False, False)
    return _MeasureShape(
        is_ported=bool(found[0]),
        holds_a_total_alone=bool(found[1]),
        repeats_a_timestep=bool(found[2]),
    )


def _build_in_horizon(plan: AggregatePlan) -> str:
    """A row whose timestep the horizon does not hold reaches no cell on either path: the
    engine joins the axis and the statement joins the weights. The bitstring below counts
    only these, because a timestep past the horizon is outside the range it covers."""
    return f"timestep_index BETWEEN 0 AND {int(plan.timestep_count) - 1}"


def _build_counted_timesteps(plan: AggregatePlan, inside: str) -> str:
    """How many timesteps of the horizon a group holds a row at, counted once each. A
    bitstring holds one bit per timestep, so two rows of one timestep light one bit."""
    if plan.timestep_count < 1:
        return "0"
    held = f"bitstring_agg(timestep_index, 0, {int(plan.timestep_count) - 1})"
    return f"coalesce(bit_count({held} FILTER (WHERE {inside})), 0)"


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
    """A row holding no number stays in. The engine adds a component's port rows before it
    reads any of them, so a NaN at one port makes that whole cell a gap, and a filter here
    would drop the NaN and leave the other port standing. Each stored leaf drops a gap
    after this, which is the same order."""
    if run_values is None or not run_values.is_file() or not holds_a_measure(plan):
        return build_empty_measures_select()
    rows = _build_measure_rows(run_values, f"NULL AS {_BUS}")
    held = f"SELECT {_COMPONENT_TYPE}, component_name, {_NAME}, timestep_index, value FROM ({rows})"
    if not shape.is_ported:
        return held
    return (
        f"SELECT {_COMPONENT_TYPE}, component_name, {_NAME}, timestep_index, "
        f"sum(value) AS value FROM ({held}) GROUP BY ALL"
    )


def _holds_a_bus_column(connection: duckdb.DuckDBPyConnection, run_values: Path) -> bool:
    """A file written before the column existed holds no bus, so no measure of it is
    carried once for each port."""
    (found,) = connection.execute(
        "SELECT count(*) FROM parquet_schema(?) WHERE name = ?", [run_values.as_posix(), _BUS]
    ).fetchone() or (0,)
    return bool(found)
