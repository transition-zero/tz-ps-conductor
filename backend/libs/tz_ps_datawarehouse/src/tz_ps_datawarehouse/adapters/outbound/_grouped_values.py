"""``NetworkWarehouse.read_grouped_values`` for every kind that keeps a stored document."""

from __future__ import annotations

from bisect import bisect_right
from collections import defaultdict
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

from tz_ps_models import (
    COMPONENT_KEY,
    TIME_KEY,
    GroupedSeries,
    GroupedTime,
    GroupedValues,
    GroupKeyValues,
    GroupLimit,
    NamedModel,
    QueriedValueKind,
    RunValueKind,
    TimeReducedBy,
    TimeReduction,
    ValueAggregate,
    ValueKind,
    ValueQuery,
)
from tz_ps_models.float_array import NON_FINITE_BY_SPELLING

from tz_ps_datawarehouse.adapters.outbound._run_values import _build_held_source
from tz_ps_datawarehouse.adapters.outbound._series_codec import _open_connection
from tz_ps_datawarehouse.adapters.outbound._sql import encode_sql_literal
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import QueriedValueHeldAsCurveError, QueryTooLargeError

if TYPE_CHECKING:
    import duckdb

MAX_ANSWER_NUMBERS = 200_000
"""Decision 46. It bounds what the process materialises, which DuckDB's memory cap does
not: measured peaks passed a 1 GiB cap at 1.8 and 1.96 GB."""

_COMPONENTS = "components"
_HELD_VALUES = "held_values"

_COMBINED_BY = {
    ValueAggregate.SUM: "sum(value)",
    ValueAggregate.MEAN: "avg(value)",
    ValueAggregate.MAX: "max(value)",
    ValueAggregate.MIN: "min(value)",
}

_SPLIT_BY_SIGN = (
    "sum(CASE WHEN value > 0 THEN value WHEN value <= 0 THEN 0 END) AS value, "
    "sum(CASE WHEN value < 0 THEN value WHEN value >= 0 THEN 0 END) AS negative"
)
"""Not ``greatest(value, 0)``, which reads a component holding no value as 0, so a group
of such components would answer 0 rather than null."""

_NO_VALUES = (
    "SELECT NULL::VARCHAR AS component_name, NULL::INTEGER AS timestep_index, "
    "NULL::DOUBLE AS value WHERE false"
)


@dataclass(frozen=True)
class _DescribedKey:
    values: GroupKeyValues
    column: str
    keeps_other: bool

    @property
    def length(self) -> int:
        return len(self.values.values) + (1 if self.values.has_other else 0)


@dataclass(frozen=True)
class _Window:
    offset: int
    end: int

    @property
    def length(self) -> int:
        return max(self.end - self.offset, 0)


def read_grouped_values(
    document: Mapping[str, Any],
    query: ValueQuery,
    limits: DuckdbLimits,
    *,
    series_files: Sequence[Path] = (),
    run_values: Path | None = None,
) -> GroupedValues:
    """``series_files`` hold at least the parquet rows of the queried attribute, and
    ``run_values`` the version's run values, as a file or a directory."""
    is_time_first = query.group_by[0] == TIME_KEY
    keys = [key for key in dict.fromkeys([*query.group_by, *query.filters]) if key != TIME_KEY]
    columns = {key: f"key_{position}" for position, key in enumerate(keys)}
    window = build_window(document, query)
    starts = _build_starts(query, window, is_time_first)
    with _open_connection(limits) as connection:
        _create_component_table(connection, document, query, keys, columns)
        _create_held_values(connection, document, query, window, series_files, run_values)
        rows, parameters = _build_rows_source(query, columns)
        _validate_no_curve_read(connection, query, columns, parameters)
        described = [
            _build_described_key(connection, key, columns[key], rows, parameters, query.limits)
            for key in query.group_by
            if key != TIME_KEY
        ]
        _create_rank_tables(connection, described)
        positions = _calculate_position_count(query, described, starts, window, is_time_first)
        _validate_answer_size(
            connection, query, described, positions, is_time_first, columns, parameters
        )
        if query.varies_over_time:
            _create_time_tables(connection, document, query, window, starts)
        combined = _read_combined_rows(
            connection, query, described, rows, parameters, window, is_time_first
        )
    return GroupedValues(
        tuple(key.values for key in described),
        _build_series(query, combined, positions, is_time_first),
        _build_time(query, window, starts, is_time_first),
    )


def build_window(document: Mapping[str, Any], query: ValueQuery) -> _Window:
    count = len(document.get("timesteps") or ())
    offset = query.time.offset
    end = count if query.time.limit is None else min(offset + query.time.limit, count)
    return _Window(offset, max(end, offset))


def _build_starts(
    query: ValueQuery, window: _Window, is_time_first: bool
) -> tuple[int, ...] | None:
    if not is_time_first or query.time.reduce is TimeReduction.M4:
        return None
    if query.time.bucket_starts is None:
        return tuple(range(window.offset, window.end))
    return tuple(start for start in query.time.bucket_starts if start < window.end)


def _create_component_table(
    connection: duckdb.DuckDBPyConnection,
    document: Mapping[str, Any],
    query: ValueQuery,
    keys: Sequence[str],
    columns: Mapping[str, str],
) -> None:
    held = _list_held_components(document, query.component_type)
    named = [
        parameter
        for parameter in document.get("parameters") or ()
        if parameter["attribute"] == query.value.name
    ]
    constants = {
        (parameter["component_type"], parameter["component_name"]): parameter["values"][0]
        for parameter in named
        if parameter.get("value_kind") == ValueKind.CONSTANT
    }
    curves = {
        (parameter["component_type"], parameter["component_name"])
        for parameter in named
        if parameter.get("value_kind") == ValueKind.CURVE
    }
    texts = [
        [_read_key_text(component, key, query.key_defaults.get(key)) for component in held]
        for key in keys
    ]
    is_attribute = query.value.kind is QueriedValueKind.ATTRIBUTE
    values = [
        _read_value(component, query, constants) if is_attribute else None for component in held
    ]
    holds_curve = [(component["component_type"], component["name"]) in curves for component in held]
    selected = ", ".join(
        [
            "unnest(?::VARCHAR[]) AS component_name",
            *(f"unnest(?::VARCHAR[]) AS {columns[key]}" for key in keys),
            "unnest(?::DOUBLE[]) AS value",
            "unnest(?::BOOLEAN[]) AS holds_curve",
        ]
    )
    connection.execute(
        f"CREATE TABLE {_COMPONENTS} AS SELECT {selected}",
        [[str(component.get("name")) for component in held], *texts, values, holds_curve],
    )


def _list_held_components(
    document: Mapping[str, Any], component_type: str
) -> list[Mapping[str, Any]]:
    wanted = NamedModel.normalise_name(component_type)
    held: dict[str, Mapping[str, Any]] = {}
    for component in document.get("components") or ():
        if NamedModel.normalise_name(component["component_type"]) != wanted:
            continue
        if component["name"] not in held or component["component_type"] == component_type:
            held[component["name"]] = component
    return list(held.values())


def _list_parameters(document: Mapping[str, Any], query: ValueQuery) -> Iterator[Mapping[str, Any]]:
    for parameter in document.get("parameters") or ():
        if (
            parameter.get("component_type") == query.component_type
            and parameter.get("attribute") == query.value.name
        ):
            yield parameter


def _is_series(parameter: Mapping[str, Any]) -> bool:
    return bool(parameter.get("value_kind", ValueKind.SERIES) == ValueKind.SERIES)


def _validate_no_curve_read(
    connection: duckdb.DuckDBPyConnection,
    query: ValueQuery,
    columns: Mapping[str, str],
    parameters: list[Any],
) -> None:
    row = connection.execute(
        f"SELECT bool_or(holds_curve) FROM {_COMPONENTS}{_build_filters(query, columns)}",
        parameters,
    ).fetchone()
    if row is not None and row[0]:
        raise QueriedValueHeldAsCurveError(query.value.name)


def _read_key_text(component: Mapping[str, Any], key: str, default: str | None) -> str | None:
    field = "name" if key == COMPONENT_KEY else key
    if field not in component:
        return default
    held = component[field]
    if isinstance(held, bool):
        return "true" if held else "false"
    return held if isinstance(held, str) else None


def _read_value(
    component: Mapping[str, Any],
    query: ValueQuery,
    constants: Mapping[tuple[str, str], Any],
) -> float | None:
    constant = (component["component_type"], component["name"])
    if constant in constants:
        return _parse_number(constants[constant])
    if query.value.name not in component:
        return query.default
    return _parse_number(component[query.value.name])


def _parse_number(held: object) -> float | None:
    if isinstance(held, str):
        return NON_FINITE_BY_SPELLING.get(held)
    if isinstance(held, bool) or not isinstance(held, (int, float)):
        return None
    return float(held)


def _create_held_values(
    connection: duckdb.DuckDBPyConnection,
    document: Mapping[str, Any],
    query: ValueQuery,
    window: _Window,
    series_files: Sequence[Path],
    run_values: Path | None,
) -> None:
    """One row per component and snapshot of the window, or one per component for a value
    that does not vary, which ``timestep_index`` holds as NULL."""
    if query.value.kind is QueriedValueKind.MEASURE:
        source = _build_measure_source(connection, query, window, run_values)
    elif query.varies_over_time:
        source = _build_series_source(connection, document, query, window, series_files)
    else:
        source = f"SELECT component_name, NULL::INTEGER AS timestep_index, value FROM {_COMPONENTS}"
    connection.execute(f"CREATE VIEW {_HELD_VALUES} AS {source}")


def _build_measure_source(
    connection: duckdb.DuckDBPyConnection,
    query: ValueQuery,
    window: _Window,
    run_values: Path | None,
) -> str:
    """A component can hold a row for each bus it is at, and its rows add up to its own
    value. A row with no ``timestep_index`` is the total over the horizon."""
    if run_values is None or not run_values.exists():
        return _NO_VALUES
    held = _build_held_source(connection, run_values)
    over_time = (
        f"timestep_index >= {window.offset} AND timestep_index < {window.end}"
        if query.varies_over_time
        else "timestep_index IS NULL"
    )
    return (
        f"SELECT component_name, timestep_index, sum(nullif(value, 'NaN'::DOUBLE)) AS value "
        f"FROM {held} "
        f"WHERE kind = {encode_sql_literal(RunValueKind.MEASURE.value)} "
        f"AND name = {encode_sql_literal(query.value.name)} "
        f"AND component_type = {encode_sql_literal(query.component_type)} AND {over_time} "
        "GROUP BY component_name, timestep_index"
    )


def _build_series_source(
    connection: duckdb.DuckDBPyConnection,
    document: Mapping[str, Any],
    query: ValueQuery,
    window: _Window,
    series_files: Sequence[Path],
) -> str:
    """A component holding no series holds its constant at every snapshot. An inline
    series is a Python value in the document already; one held apart stays in parquet."""
    inline: list[tuple[str, int, float | None]] = []
    held_apart: set[str] = set()
    for parameter in _list_parameters(document, query):
        if not _is_series(parameter):
            continue
        name = str(parameter.get("component_name"))
        held_apart.add(name)
        values = parameter.get("values")
        if isinstance(values, list):
            inline.extend(
                (name, index, _parse_number(values[index]))
                for index in range(window.offset, min(window.end, len(values)))
            )
    connection.execute(
        "CREATE TABLE inline_values AS SELECT unnest(?::VARCHAR[]) AS component_name, "
        "unnest(?::INTEGER[]) AS timestep_index, unnest(?::DOUBLE[]) AS value",
        [[row[0] for row in inline], [row[1] for row in inline], [row[2] for row in inline]],
    )
    connection.execute(
        "CREATE TABLE held_apart AS SELECT unnest(?::VARCHAR[]) AS component_name",
        [sorted(held_apart)],
    )
    sources = [
        f"SELECT component_name, range::INTEGER AS timestep_index, value FROM {_COMPONENTS}, "
        f"{f'range({window.offset}, {window.end})' if window.length else 'range(0)'} "
        "WHERE component_name NOT IN (SELECT component_name FROM held_apart)",
        "SELECT component_name, timestep_index, value FROM inline_values",
    ]
    if series_files:
        listed = ", ".join(encode_sql_literal(file.as_posix()) for file in series_files)
        sources.append(
            "SELECT component_name, timestep_index, value FROM "
            f"read_parquet([{listed}], union_by_name = true) "
            f"WHERE component_type = {encode_sql_literal(query.component_type)} "
            f"AND attribute = {encode_sql_literal(query.value.name)} "
            f"AND timestep_index >= {window.offset} AND timestep_index < {window.end}"
        )
    return " UNION ALL ".join(sources)


def _build_filters(query: ValueQuery, columns: Mapping[str, str]) -> str:
    conditions = [f"list_contains(?, {columns[key]})" for key in query.filters]
    return f" WHERE {' AND '.join(conditions)}" if conditions else ""


def _build_rows_source(query: ValueQuery, columns: Mapping[str, str]) -> tuple[str, list[Any]]:
    where = _build_filters(query, columns)
    return (
        f"(SELECT {_COMPONENTS}.* EXCLUDE (value), {_HELD_VALUES}.timestep_index, "
        f"nullif({_HELD_VALUES}.value, 'NaN'::DOUBLE) AS value FROM {_COMPONENTS} "
        f"JOIN {_HELD_VALUES} USING (component_name){where})",
        [sorted(kept) for kept in query.filters.values()],
    )


def _build_described_key(
    connection: duckdb.DuckDBPyConnection,
    key: str,
    column: str,
    rows: str,
    parameters: list[Any],
    limits: Mapping[str, GroupLimit],
) -> _DescribedKey:
    """Groups rank by the sum of their absolute values, whatever the aggregate, so the
    groups kept are the same however their components combine."""
    ranked = [
        row[0]
        for row in connection.execute(
            f"SELECT {column} FROM {rows} GROUP BY {column} "
            f"ORDER BY sum(abs(value)) DESC NULLS LAST, {column} NULLS LAST",
            parameters,
        ).fetchall()
    ]
    limit = limits.get(key)
    kept = ranked if limit is None else ranked[: limit.count]
    keeps_other = limit is not None and limit.other
    return _DescribedKey(
        GroupKeyValues(key, tuple(kept), len(ranked), keeps_other and len(kept) < len(ranked)),
        column,
        keeps_other,
    )


def _calculate_position_count(
    query: ValueQuery,
    described: Sequence[_DescribedKey],
    starts: tuple[int, ...] | None,
    window: _Window,
    is_time_first: bool,
) -> int:
    if not is_time_first:
        return described[0].length if described else 1
    if query.time.reduce is TimeReduction.M4:
        return min(4 * (query.time.max_points or 0), window.length)
    return len(starts or ())


def _validate_answer_size(
    connection: duckdb.DuckDBPyConnection,
    query: ValueQuery,
    described: Sequence[_DescribedKey],
    positions: int,
    is_time_first: bool,
    columns: Mapping[str, str],
    parameters: list[Any],
) -> None:
    """Checked once the ranking is known and before the main statement runs. A series is a
    combination of the other keys' groups that a component falls in, so its count is read
    off the components; ``negative`` and ``at`` count toward the size."""
    listed = ", ".join(
        f"group_{position}" for position in range(0 if is_time_first else 1, len(described))
    )
    labels, joins, kept = _build_labelling(described)
    (series,) = connection.execute(
        f"SELECT count(*) FROM (SELECT DISTINCT {listed or 'true'} FROM (SELECT held.*{labels} "
        f"FROM (SELECT * FROM {_COMPONENTS} SEMI JOIN {_HELD_VALUES} USING (component_name)"
        f"{_build_filters(query, columns)}) AS held "
        f"{joins}{f' WHERE {kept}' if kept else ''}))",
        parameters,
    ).fetchone() or (0,)
    doubled = query.split_by_sign or query.time.reduce is TimeReduction.M4 and is_time_first
    numbers = series * positions * (2 if doubled else 1)
    if numbers > MAX_ANSWER_NUMBERS:
        raise QueryTooLargeError(numbers, MAX_ANSWER_NUMBERS)


def _create_time_tables(
    connection: duckdb.DuckDBPyConnection,
    document: Mapping[str, Any],
    query: ValueQuery,
    window: _Window,
    starts: tuple[int, ...] | None,
) -> None:
    """Each snapshot of the window with its bucket and its weighting, 1 where the document
    holds none of that name."""
    snapshots = list(range(window.offset, window.end))
    held = (document.get("snapshot_weightings") or {}).get(query.time_weighting or "")
    weights = [
        1.0 if held is None or index >= len(held) else _parse_number(held[index])
        for index in snapshots
    ]
    buckets = [0 if starts is None else bisect_right(starts, index) - 1 for index in snapshots]
    connection.execute(
        "CREATE TABLE snapshots AS SELECT unnest(?::INTEGER[]) AS timestep_index, "
        "unnest(?::INTEGER[]) AS bucket, unnest(?::DOUBLE[]) AS weight",
        [snapshots, buckets, weights],
    )


def _read_combined_rows(
    connection: duckdb.DuckDBPyConnection,
    query: ValueQuery,
    described: Sequence[_DescribedKey],
    rows: str,
    parameters: list[Any],
    window: _Window,
    is_time_first: bool,
) -> list[tuple[Any, ...]]:
    """Each row is a position along the answer's first key, then an index into each other
    key, then the value and its negative part. The components are combined in each
    snapshot first and over time second (decision 33). The components are relabelled
    before they combine, because a mean, maximum or minimum of Other cannot be worked out
    from the groups' own numbers."""
    labels, joins, kept = _build_labelling(described)
    groups = [f"group_{position}" for position in range(len(described))]
    combined = (
        _SPLIT_BY_SIGN
        if query.split_by_sign
        else f"{_COMBINED_BY[query.aggregate]} AS value, NULL::DOUBLE AS negative"
    )
    statement = (
        f"WITH labelled AS (SELECT held.timestep_index, held.value{labels} "
        f"FROM {rows} AS held {joins}{f' WHERE {kept}' if kept else ''}), "
        f"across AS (SELECT {''.join(f'{group}, ' for group in groups)}timestep_index, "
        f"{combined} FROM labelled GROUP BY ALL) "
        + _build_over_time(query, groups, window, is_time_first)
    )
    return connection.execute(statement, parameters).fetchall()


def _create_rank_tables(
    connection: duckdb.DuckDBPyConnection, described: Sequence[_DescribedKey]
) -> None:
    for position, key in enumerate(described):
        connection.execute(
            f"CREATE TABLE rank_{position} AS SELECT unnest(?::VARCHAR[]) AS label, "
            "unnest(?::INTEGER[]) AS position",
            [list(key.values.values), list(range(len(key.values.values)))],
        )


def _build_labelling(described: Sequence[_DescribedKey]) -> tuple[str, str, str]:
    """Each key's kept groups become their positions, and a group left out the position
    after the last, Other, or is dropped."""
    labels = "".join(
        f", coalesce(rank_{position}.position, {len(key.values.values)}) AS group_{position}"
        for position, key in enumerate(described)
    )
    joins = " ".join(
        f"LEFT JOIN rank_{position} ON rank_{position}.label IS NOT DISTINCT FROM held.{key.column}"
        for position, key in enumerate(described)
    )
    kept = " AND ".join(
        f"rank_{position}.position IS NOT NULL"
        for position, key in enumerate(described)
        if not key.keeps_other
    )
    return labels, joins, kept


def _build_over_time(
    query: ValueQuery, groups: Sequence[str], window: _Window, is_time_first: bool
) -> str:
    position, others = ("bucket", groups) if is_time_first else (groups[0], groups[1:])
    other_columns = "".join(f", {group}" for group in others)
    if not query.varies_over_time:
        return f"SELECT {position}{other_columns}, value, negative FROM across"
    if query.time.reduce is TimeReduction.M4 and is_time_first:
        listed = "".join(f"{group}, " for group in groups)
        columns = min(query.time.max_points or 0, window.length)
        return (
            f", columned AS (SELECT *, floor((timestep_index - {window.offset})::BIGINT * "
            f"{columns} / {max(window.length, 1)})::INTEGER AS column_index "
            "FROM across), "
            f"picked AS (SELECT {listed}column_index, min(timestep_index) AS first, "
            "max(timestep_index) AS last, arg_min(timestep_index, value) AS lowest, "
            "arg_max(timestep_index, value) AS highest FROM columned GROUP BY ALL), "
            f"points AS (SELECT DISTINCT {listed}unnest([first, last, lowest, highest]) "
            "AS timestep_index FROM picked) "
            f"SELECT timestep_index{other_columns}, value, NULL FROM points "
            f"JOIN across USING ({listed}timestep_index) ORDER BY timestep_index"
        )
    reduce = (
        "sum({part})"
        if query.is_weighted
        else "sum({part} * weight) FILTER (WHERE {part} IS NOT NULL AND weight <> 0) / "
        "nullif(sum(weight) FILTER (WHERE {part} IS NOT NULL), 0)"
    )
    return (
        f"SELECT {position}{other_columns}, {reduce.format(part='value')}, "
        f"{reduce.format(part='negative')} "
        "FROM across JOIN snapshots USING (timestep_index) GROUP BY ALL"
    )


def _build_series(
    query: ValueQuery,
    rows: Sequence[tuple[Any, ...]],
    positions: int,
    is_time_first: bool,
) -> tuple[GroupedSeries, ...]:
    is_m4 = query.time.reduce is TimeReduction.M4 and is_time_first
    values: defaultdict[tuple[int, ...], list[float | None]] = defaultdict(
        lambda: [] if is_m4 else [None] * positions
    )
    negative: defaultdict[tuple[int, ...], list[float | None]] = defaultdict(
        lambda: [None] * positions
    )
    at: defaultdict[tuple[int, ...], list[int]] = defaultdict(list)
    for row in rows:
        groups = tuple(int(position) for position in row[1:-2])
        if is_m4:
            values[groups].append(row[-2])
            at[groups].append(int(row[0]))
            continue
        values[groups][row[0]] = row[-2]
        if query.split_by_sign:
            negative[groups][row[0]] = row[-1]
    return tuple(
        GroupedSeries(
            groups,
            tuple(values[groups]),
            tuple(negative[groups]) if groups in negative else None,
            tuple(at[groups]) if groups in at else None,
        )
        for groups in sorted(values)
    )


def _build_time(
    query: ValueQuery,
    window: _Window,
    starts: tuple[int, ...] | None,
    is_time_first: bool,
) -> GroupedTime | None:
    if not query.varies_over_time:
        return None
    if query.time.reduce is TimeReduction.M4 and is_time_first:
        reduced_by = TimeReducedBy.M4
    elif query.is_weighted:
        reduced_by = TimeReducedBy.SUM
    else:
        reduced_by = TimeReducedBy.MEAN
    return GroupedTime(window.offset, window.length, reduced_by, starts)
