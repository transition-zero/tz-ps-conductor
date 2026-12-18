"""One formula answered as a streaming aggregate over the values this version holds.

The plan names two tables and this module binds them: the series a version keeps, whether
inline in its document or apart in parquet, and the measures a run wrote. DuckDB reads one
row group at a time, so none of a stored number becomes a Python object and the cost does
not grow with the network.

Only what the plan reads is bound. A version holds every series of every component, and a
formula names a few of them, so binding the rest costs a read of every series for one
number.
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
    build_series_components,
)
from tz_ps_models import SeriesIdentity, build_coordinates_text
from tz_ps_models.float_array import build_float_array

from tz_ps_datawarehouse._sql import encode_sql_literal
from tz_ps_datawarehouse.adapters.outbound._expression_answer import (
    AggregateAnswer,
    build_aggregate_answer,
    read_aggregate_columns,
)
from tz_ps_datawarehouse.adapters.outbound._series_arrays import (
    MisindexedSeries,
    MisindexedSeriesError,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    StoredSeries,
    _encode_file_list,
    _open_connection,
    build_parameter_identity,
    build_partition_pair,
    is_a_series,
    is_held_apart,
    read_series_length,
)
from tz_ps_datawarehouse.adapters.outbound._series_files import read_parquet_series_lengths
from tz_ps_datawarehouse.adapters.outbound.git_document_store._series_aggregates import (
    read_proven_series,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import AggregateOutOfMemoryError, MisindexedMeasureError

if TYPE_CHECKING:
    import duckdb

_PARAMETERS = "parameters"

_COMPONENT_TYPE = "component_type"

_NAME = "name"

_ATTRIBUTE = "attribute"

_TIMESTEP = "timestep_index"

_BUS = "bus"
_COORDINATES = "coordinates"

_INLINE = "inline_series"

_VALUES = "values"

_SERIES_COLUMNS = "component_type VARCHAR, component_name VARCHAR, attribute VARCHAR"

_KEYS = "expression_measure_keys"

_SERIES_KEYS = "expression_series_keys"

_SHAPE = "expression_measure_shape"

_SHAPE_COLUMNS = (
    "component_type VARCHAR, component_name VARCHAR, name VARCHAR, buses BIGINT, "
    "over_time BIGINT, totals BIGINT, repeated BIGINT"
)


@dataclass(frozen=True)
class VersionFiles:
    """The files of one version a formula read opens. ``aggregates`` is the file the write
    stored beside the partitions (decision 32), or None where the version holds none."""

    stored: StoredSeries
    run_values: Path | None
    aggregates: Path | None


def read_expression_aggregate(
    plan: AggregatePlan, document: Mapping[str, Any], files: VersionFiles, limits: DuckdbLimits
) -> AggregateAnswer:
    """A check of the files that outgrows the memory cap is refused as the statement itself
    is, as AggregateOutOfMemoryError."""
    import duckdb

    try:
        with _open_connection(limits) as connection:
            return _read_aggregate_in(connection, plan, document, files)
    except duckdb.OutOfMemoryException as error:
        raise AggregateOutOfMemoryError(str(error)) from error


def _read_aggregate_in(
    connection: duckdb.DuckDBPyConnection,
    plan: AggregatePlan,
    document: Mapping[str, Any],
    files: VersionFiles,
) -> AggregateAnswer:
    statement = build_aggregate_statement(plan)
    named = _NamedSeries.build(plan, document)
    proven = read_proven_series(connection, files.aggregates, named.held_apart)
    _create_series_view(connection, plan, named, files.stored)
    _validate_series_shape(connection, plan, named.list_unproven(proven))
    _create_measure_keys(connection, plan)
    shape = _read_measure_shape(connection, plan, files.run_values)
    _validate_measure_shape(plan, shape)
    _create_measures_view(connection, plan, files.run_values, shape)
    found = read_aggregate_columns(connection, statement)
    return build_aggregate_answer(statement, found)


@dataclass(frozen=True)
class _NamedSeries:
    """The series of the plan's leaves that the document holds: inline with their values,
    and held apart with the length the document gives."""

    inline: list[tuple[SeriesIdentity, Sequence[Any]]]
    held_apart: dict[SeriesIdentity, int]

    @classmethod
    def build(cls, plan: AggregatePlan, document: Mapping[str, Any]) -> _NamedSeries:
        return cls(_list_inline_series(plan, document), build_wanted_series_lengths(plan, document))

    def list_unproven(self, proven: Collection[SeriesIdentity]) -> list[SeriesIdentity]:
        """Every inline series, and each series held apart that the stored aggregates do
        not prove."""
        held_apart = [identity for identity in self.held_apart if identity not in proven]
        return [identity for identity, _ in self.inline] + held_apart


@dataclass(frozen=True)
class _MeasureShape:
    """What one pass over the measures a plan reads says about their rows."""

    is_ported: bool
    """Some component holds a row for more than one bus, so its rows must be added up.
    Which components those are stays in the shape table, which the measures view reads."""
    holds_a_total_alone: bool
    """A component holds a measure's total over the horizon and none of its rows over
    time. A formula repeats that total at every timestep and one aggregate reads no cell,
    so a read of it is refused."""
    repeats_a_timestep: bool
    """A component that holds one bus' rows holds two rows of one timestep, or two totals
    of a measure that is one number over the horizon. A formula adds those rows and one
    aggregate reads them apart, so the read is refused. Two shapes are not counted here: a
    component whose ports are added up, because adding them adds a repeated row too, and
    two totals of a measure that varies over time, which neither path reads."""
    has_coordinates_column: bool = False
    """The file holds the ``coordinates`` column, so a row can be one label's."""


def holds_a_measure(plan: AggregatePlan) -> bool:
    return any(leaf.is_measure for leaf in plan.stored)


def build_wanted_series_lengths(
    plan: AggregatePlan, document: Mapping[str, Any]
) -> dict[SeriesIdentity, int]:
    """The parquet series the plan's series leaves read, each with the length the document
    gives, in the document's own spellings, which is what names a stored file. A formula
    that reads no series wants none."""
    named = build_series_components(plan)
    return {
        identity: length
        for identity, length in read_parquet_series_lengths(document).items()
        if identity.component_name
        in named.get(_build_pair(identity.component_type, identity.attribute), ())
    }


def _build_pair(component_type: str, attribute: str) -> tuple[str, str]:
    """A formula can spell a component type in another case than the document does."""
    return component_type.strip().lower(), attribute


def _create_series_view(
    connection: duckdb.DuckDBPyConnection,
    plan: AggregatePlan,
    named: _NamedSeries,
    stored: StoredSeries,
) -> None:
    """A series this version keeps in its document is at most the inline limit long, so it
    travels into a table of its own and joins the parquet rows there."""
    _create_inline_table(connection, named.inline)
    parquet = _build_parquet_select(plan, named.held_apart, stored)
    connection.execute(
        f"CREATE TEMP VIEW {SERIES_TABLE} AS SELECT * FROM {_INLINE} UNION ALL BY NAME {parquet}"
    )


def _build_parquet_select(
    plan: AggregatePlan, wanted: Mapping[SeriesIdentity, int], stored: StoredSeries
) -> str:
    """A gap is a row whose value is NaN, and it stays in: the statement tells a series of
    nothing but gaps from a component that stores no series. Naming the files lets DuckDB
    read only the ones holding a wanted series."""
    files = stored.list_files_holding(wanted) if wanted else []
    if not files:
        return f"SELECT * FROM {_INLINE} WHERE false"
    pairs = {build_partition_pair(identity) for identity in wanted}
    return (
        "SELECT component_type, component_name, attribute, timestep_index, value "
        f"FROM read_parquet({_encode_file_list(files)}, hive_partitioning=true, "
        "hive_types_autocast=false) "
        f"WHERE timestep_index IS NOT NULL AND ({_build_partition_filter(pairs)})"
    )


def _build_partition_filter(wanted: Collection[tuple[str, str]]) -> str:
    return " OR ".join(
        f"(component_type = {encode_sql_literal(kind)} "
        f"AND attribute = {encode_sql_literal(attribute)})"
        for kind, attribute in sorted(wanted)
    )


def _create_inline_table(
    connection: duckdb.DuckDBPyConnection, inline: Sequence[tuple[SeriesIdentity, Sequence[Any]]]
) -> None:
    connection.execute(
        f"CREATE TEMP TABLE {_INLINE} ({_SERIES_COLUMNS}, timestep_index INTEGER, value DOUBLE)"
    )
    for identity, values in inline:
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
    named = build_series_components(plan)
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


def _validate_series_shape(
    connection: duckdb.DuckDBPyConnection,
    plan: AggregatePlan,
    unproven: Collection[SeriesIdentity],
) -> None:
    """A series that holds one timestep of the horizon twice is refused.

    That is the one shape a statement cannot answer as a read of the values answers it: a
    read puts each value at the place its index names, so one of the two wins, where a
    statement reads both as cells and adds them, so `read_series_arrays` refuses such a
    series rather than reading it. `read_staged_series` does not: it copies the rows into
    a handover and puts each value at its index, so it answers a number for this file where
    this read answers a refusal. Nothing else here is refused, because that reader reads
    everything else as a gap: a timestep no row names, fewer rows than the document
    declares, and a row past the horizon, which this count leaves out as that read drops it.

    One group per series the formula reads, which is a few thousand groups, and each counts
    its own timesteps in a bitstring. ``count(DISTINCT timestep_index)`` answers the same
    number and holds one entry for every cell: it measured three times the time and six
    times the peak memory of the read it guards.

    Only ``unproven`` is read: a series the stored aggregates prove holds each index once,
    and a row the document names no series for is the writer's to keep out
    (`backend/libs/tz_ps_datawarehouse/CLAUDE.md`, the JSON adapters).
    """
    if not plan.stored or not unproven:
        return
    _create_series_keys(connection, unproven)
    inside = _build_in_horizon(plan)
    counted = _build_counted_timesteps(plan, inside)
    found = connection.execute(
        f"SELECT held.{_COMPONENT_TYPE}, held.component_name, held.{_ATTRIBUTE}, "
        f"count(*) FILTER (WHERE {inside}), {counted} "
        f"FROM {SERIES_TABLE} AS held JOIN {_SERIES_KEYS} AS keys "
        f"ON lower(held.{_COMPONENT_TYPE}) = keys.{_COMPONENT_TYPE} "
        f"AND held.{_ATTRIBUTE} = keys.{_ATTRIBUTE} "
        "AND held.component_name = keys.component_name GROUP BY ALL"
    ).fetchall()
    _validate_no_repeated_timestep(found)


def _create_series_keys(
    connection: duckdb.DuckDBPyConnection, unproven: Collection[SeriesIdentity]
) -> None:
    """A join rather than a list each row is tested against, which costs what the measure
    keys measured."""
    connection.execute(
        f"CREATE TEMP TABLE {_SERIES_KEYS} "
        f"({_COMPONENT_TYPE} VARCHAR, {_ATTRIBUTE} VARCHAR, component_name VARCHAR)"
    )
    held = sorted(
        {
            (*_build_pair(identity.component_type, identity.attribute), identity.component_name)
            for identity in unproven
        }
    )
    connection.execute(
        f"INSERT INTO {_SERIES_KEYS} SELECT unnest(?::VARCHAR[]), unnest(?::VARCHAR[]), "
        "unnest(?::VARCHAR[])",
        [list(column) for column in zip(*held, strict=True)],
    )


def _validate_no_repeated_timestep(found: Sequence[Sequence[Any]]) -> None:
    """Raises MisindexedSeriesError naming every series that holds one in-horizon timestep
    more than once, not only the first.

    Fewer rows than the horizon is not counted here, whichever index is missing. The
    reader this read answers like puts each row at the index it names and leaves the rest a
    gap, so a series missing its first index, or one inside it, answers rather than
    refusing. Only a repeated index gives the two readers different numbers.
    """
    repeated = [
        MisindexedSeries(
            SeriesIdentity(str(component_type), str(component_name), str(attribute)),
            f"series {attribute!r} of {component_type} {component_name!r} holds {rows} "
            f"row(s) over {distinct} distinct timestep index(es) inside the horizon; "
            "one aggregate adds two rows of one timestep where a read of the values keeps "
            "one of them",
        )
        for component_type, component_name, attribute, rows, distinct in found
        if rows and int(distinct) < int(rows)
    ]
    if repeated:
        raise MisindexedSeriesError(sorted(repeated, key=lambda series: series.identity))


def _create_measure_keys(connection: duckdb.DuckDBPyConnection, plan: AggregatePlan) -> None:
    """One row per measure and component a leaf of the plan reads, which both the shape
    check and the measures view join.

    A join rather than a list each row is tested against: the test runs for every row of
    the file, which measured 5.46 seconds at 8,000 components against 0.032 for the join.
    The keys carry the measure as well as the component, because two leaves of one formula
    can select different components, and a row neither of them reads must not be checked
    or added up. Each key goes in once, however many leaves name it: a formula can read one
    measure twice, as ``sum(where(revenue(Line) > 0, revenue(Line)))`` does, and a key held
    twice would join every row of that measure twice.
    """
    connection.execute(
        f"CREATE TEMP TABLE {_KEYS} "
        f"({_COMPONENT_TYPE} VARCHAR, {_NAME} VARCHAR, component_name VARCHAR)"
    )
    held = sorted(
        {
            (key.component_type.strip().lower(), leaf.name, key.name)
            for leaf in plan.stored
            if leaf.is_measure
            for key in leaf.components
        }
    )
    if not held:
        return
    connection.execute(
        f"INSERT INTO {_KEYS} SELECT unnest(?::VARCHAR[]), unnest(?::VARCHAR[]), "
        "unnest(?::VARCHAR[])",
        [list(column) for column in zip(*held, strict=True)],
    )


def _build_measure_rows(
    run_values: Path, bus: str, has_coordinates_column: bool, coordinates: Mapping[str, str]
) -> str:
    """Every row of the file that a leaf of the plan reads, by measure and component.

    Only the rows of the labels the plan names, or those that name no label: a network that
    holds a dimension holds a set of rows for each label, and a formula that read them all
    would add the labels together. A file with no ``coordinates`` column holds no row of
    any label."""
    wanted = build_coordinates_text(coordinates)
    if has_coordinates_column:
        label = "NULL" if wanted is None else encode_sql_literal(wanted)
        unlabelled = f" AND held.{_COORDINATES} IS NOT DISTINCT FROM {label}"
    else:
        unlabelled = "" if wanted is None else " AND false"
    return (
        f"SELECT held.{_COMPONENT_TYPE}, held.component_name, held.{_NAME}, {bus}, "
        "held.timestep_index, held.value "
        f"FROM read_parquet({encode_sql_literal(run_values.as_posix())}) AS held "
        f"JOIN {_KEYS} AS keys ON lower(held.{_COMPONENT_TYPE}) = keys.{_COMPONENT_TYPE} "
        f"AND held.{_NAME} = keys.{_NAME} AND held.component_name = keys.component_name "
        f"WHERE held.kind = 'measure'{unlabelled}"
    )


def _validate_measure_shape(plan: AggregatePlan, shape: _MeasureShape) -> None:
    named = ", ".join(sorted({leaf.name for leaf in plan.stored if leaf.is_measure}))
    if shape.holds_a_total_alone:
        raise MisindexedMeasureError(
            f"a component holds the total of {named} and none of its rows over time"
        )
    if shape.repeats_a_timestep:
        raise MisindexedMeasureError(
            f"a component and bus hold more than one row of {named} at one timestep"
        )


def _read_measure_shape(
    connection: duckdb.DuckDBPyConnection, plan: AggregatePlan, run_values: Path | None
) -> _MeasureShape:
    """One pass over the rows the plan reads, grouped by component and bus, which leaves a
    table of one row for each measure and component the formula reads.

    That is a few thousand groups, where a group per component and timestep would be one
    for every cell of the network, which is what this path exists not to hold.
    """
    connection.execute(f"CREATE TEMP TABLE {_SHAPE} ({_SHAPE_COLUMNS})")
    if run_values is None or not run_values.is_file() or not holds_a_measure(plan):
        return _MeasureShape(is_ported=False, holds_a_total_alone=False, repeats_a_timestep=False)
    bus = f"held.{_BUS}" if _holds_a_column(connection, run_values, _BUS) else f"NULL AS {_BUS}"
    has_coordinates_column = _holds_a_column(connection, run_values, _COORDINATES)
    coordinates = dict(plan.coordinates)
    named = f"{_COMPONENT_TYPE}, component_name, {_NAME}"
    inside = _build_in_horizon(plan)
    rows = _build_measure_rows(run_values, bus, has_coordinates_column, coordinates)
    connection.execute(
        f"INSERT INTO {_SHAPE} "
        f"WITH rows AS ({rows}), "
        f"per_bus AS (SELECT {named}, {_BUS}, "
        "count(timestep_index) AS over_time, "
        f"count(timestep_index) FILTER (WHERE {inside}) AS inside, "
        "count(*) FILTER (WHERE timestep_index IS NULL) AS totals, "
        f"{_build_counted_timesteps(plan, inside)} AS timesteps FROM rows GROUP BY ALL) "
        f"SELECT {named}, count(*) AS buses, sum(over_time) AS over_time, "
        "max(totals) AS totals, max(inside - timesteps) AS repeated "
        "FROM per_bus GROUP BY ALL"
    )
    found = connection.execute(
        "SELECT coalesce(bool_or(buses > 1), false), "
        f"coalesce(bool_or(over_time = 0 AND ({_build_over_time_filter(plan)})), false), "
        "coalesce(bool_or((repeated > 0 OR (totals > 1 AND NOT "
        f"({_build_over_time_filter(plan)}))) AND buses = 1), false) "
        f"FROM {_SHAPE}"
    ).fetchone() or (False, False, False)
    return _MeasureShape(
        is_ported=bool(found[0]),
        holds_a_total_alone=bool(found[1]),
        repeats_a_timestep=bool(found[2]),
        has_coordinates_column=has_coordinates_column,
    )


def _build_in_horizon(plan: AggregatePlan) -> str:
    """A row whose timestep the horizon does not hold reaches no cell, because the
    statement joins the weights. The bitstring below counts only these, because a timestep
    past the horizon is outside the range it covers."""
    first = int(plan.first_timestep)
    return f"timestep_index BETWEEN {first} AND {first + int(plan.timestep_count) - 1}"


def _build_counted_timesteps(plan: AggregatePlan, inside: str) -> str:
    """How many timesteps of the horizon a group holds a row at, counted once each. A
    bitstring holds one bit per timestep, so two rows of one timestep light one bit."""
    if plan.timestep_count < 1:
        return "0"
    first = int(plan.first_timestep)
    held = f"bitstring_agg(timestep_index, {first}, {first + int(plan.timestep_count) - 1})"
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
    the view with no rows: a formula naming a measure then holds no cell."""
    held = _build_measures_select(plan, run_values, shape)
    connection.execute(f"CREATE TEMP VIEW {MEASURES_TABLE} AS {held}")


def _build_measures_select(
    plan: AggregatePlan, run_values: Path | None, shape: _MeasureShape
) -> str:
    """A row holding no number stays in. A formula adds a component's port rows before it
    reads any of them, so a NaN at one port makes that whole cell a gap, and a filter here
    would drop the NaN and leave the other port standing. Each stored leaf drops a gap
    after this, which is the same order."""
    if run_values is None or not run_values.is_file() or not holds_a_measure(plan):
        return build_empty_measures_select()
    rows = _build_measure_rows(
        run_values, f"NULL AS {_BUS}", shape.has_coordinates_column, dict(plan.coordinates)
    )
    held = f"SELECT {_COMPONENT_TYPE}, component_name, {_NAME}, timestep_index, value FROM ({rows})"
    if not shape.is_ported:
        return held
    return f"{_build_single_bus_select(held)} UNION ALL BY NAME {_build_ported_select(held)}"


def _build_single_bus_select(held: str) -> str:
    """A component that holds one bus' rows: each row is its own cell, so nothing is added.

    Only the components the shape table marks as ported go through the sum below. A sum
    over every measure row would hold one group for every cell of the network, which a
    file where one component of thousands carries a port measured as out of memory at a
    128 MB cap, where the same read without that one row answers.
    """
    return f"SELECT * FROM ({held}) AS held WHERE NOT {_build_is_ported('held')}"


def _build_ported_select(held: str) -> str:
    return (
        f"SELECT {_COMPONENT_TYPE}, component_name, {_NAME}, timestep_index, "
        f"sum(value) AS value FROM ({held}) AS held WHERE {_build_is_ported('held')} GROUP BY ALL"
    )


def _build_is_ported(rows: str) -> str:
    return (
        f"EXISTS (SELECT 1 FROM {_SHAPE} AS shape WHERE shape.buses > 1 "
        f"AND shape.{_COMPONENT_TYPE} = {rows}.{_COMPONENT_TYPE} "
        f"AND shape.{_NAME} = {rows}.{_NAME} "
        f"AND shape.component_name = {rows}.component_name)"
    )


def _holds_a_column(connection: duckdb.DuckDBPyConnection, run_values: Path, column: str) -> bool:
    """A file written before a column existed lacks it: with no bus, no measure of it is
    carried once for each port, and with no coordinates, no row of it is one label's."""
    (found,) = connection.execute(
        "SELECT count(*) FROM parquet_schema(?) WHERE name = ?", [run_values.as_posix(), column]
    ).fetchone() or (0,)
    return bool(found)
