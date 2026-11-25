"""``NetworkWarehouse.read_grouped_values`` for every kind that keeps a stored document."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from tz_ps_models import (
    COMPONENT_KEY,
    GroupedSeries,
    GroupedValues,
    GroupKeyValues,
    GroupLimit,
    NamedModel,
    ValueAggregate,
    ValueKind,
    ValueQuery,
)
from tz_ps_models.float_array import NON_FINITE_BY_SPELLING

from tz_ps_datawarehouse.adapters.outbound._series_codec import _open_connection
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import QueriedValueHeldAsCurveError

if TYPE_CHECKING:
    import duckdb

_COMPONENTS = "components"

_COMBINED_BY = {
    ValueAggregate.SUM: "sum(value)",
    ValueAggregate.MEAN: "avg(value)",
    ValueAggregate.MAX: "max(value)",
    ValueAggregate.MIN: "min(value)",
}

_SPLIT_BY_SIGN = (
    "sum(CASE WHEN value > 0 THEN value WHEN value <= 0 THEN 0 END), "
    "sum(CASE WHEN value < 0 THEN value WHEN value >= 0 THEN 0 END)"
)
"""Not ``greatest(value, 0)``, which reads a component holding no value as 0, so a group
of such components would answer 0 rather than null."""


def read_grouped_values(
    document: Mapping[str, Any], query: ValueQuery, limits: DuckdbLimits
) -> GroupedValues:
    keys = list(dict.fromkeys([*query.group_by, *query.filters]))
    columns = {key: f"key_{position}" for position, key in enumerate(keys)}
    with _open_connection(limits) as connection:
        _create_component_table(connection, document, query, keys, columns)
        filtered, parameters = _build_filtered_source(query, columns)
        _validate_no_curve_read(connection, query, filtered, parameters)
        described = [
            _build_described_key(connection, key, columns[key], filtered, parameters, query.limits)
            for key in query.group_by
        ]
        rows = _read_combined_rows(connection, query, described, filtered, parameters)
    return GroupedValues(tuple(key.values for key in described), _build_series(described, rows))


@dataclass(frozen=True)
class _DescribedKey:
    values: GroupKeyValues
    column: str
    keeps_other: bool

    @property
    def length(self) -> int:
        return len(self.values.values) + (1 if self.values.has_other else 0)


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
    values = [_read_value(component, query, constants) for component in held]
    holds_curve = [(component["component_type"], component["name"]) in curves for component in held]
    selected = ", ".join(
        [
            *(f"unnest(?::VARCHAR[]) AS {columns[key]}" for key in keys),
            "unnest(?::DOUBLE[]) AS value",
            "unnest(?::BOOLEAN[]) AS holds_curve",
        ]
    )
    connection.execute(
        f"CREATE TABLE {_COMPONENTS} AS SELECT {selected}", [*texts, values, holds_curve]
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


def _validate_no_curve_read(
    connection: duckdb.DuckDBPyConnection, query: ValueQuery, filtered: str, parameters: list[Any]
) -> None:
    row = connection.execute(f"SELECT bool_or(holds_curve) FROM {filtered}", parameters).fetchone()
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
        return _read_number(constants[constant])
    if query.value.name not in component:
        return query.default
    return _read_number(component[query.value.name])


def _read_number(held: Any) -> float | None:
    if isinstance(held, str):
        return NON_FINITE_BY_SPELLING.get(held)
    if isinstance(held, bool) or not isinstance(held, (int, float)):
        return None
    return float(held)


def _build_filtered_source(query: ValueQuery, columns: Mapping[str, str]) -> tuple[str, list[Any]]:
    conditions = [f"list_contains(?, {columns[key]})" for key in query.filters]
    where = f" WHERE {' AND '.join(conditions)}" if conditions else ""
    return (
        f"(SELECT * FROM {_COMPONENTS}{where})",
        [sorted(kept) for kept in query.filters.values()],
    )


def _build_described_key(
    connection: duckdb.DuckDBPyConnection,
    key: str,
    column: str,
    filtered: str,
    parameters: list[Any],
    limits: Mapping[str, GroupLimit],
) -> _DescribedKey:
    """Groups rank by the sum of their absolute values, whatever the aggregate, so the
    groups kept are the same however their components combine."""
    ranked = [
        row[0]
        for row in connection.execute(
            f"SELECT {column} FROM {filtered} GROUP BY {column} "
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


def _read_combined_rows(
    connection: duckdb.DuckDBPyConnection,
    query: ValueQuery,
    described: Sequence[_DescribedKey],
    filtered: str,
    parameters: list[Any],
) -> list[tuple[Any, ...]]:
    """Each key's kept groups become their positions, and a group left out the position
    after the last, Other, or is dropped. The components are relabelled before they
    combine, because a mean, maximum or minimum of Other cannot be worked out from the
    groups' own numbers."""
    for position, key in enumerate(described):
        connection.execute(
            f"CREATE TABLE rank_{position} AS SELECT unnest(?::VARCHAR[]) AS label, "
            "unnest(?::INTEGER[]) AS position",
            [list(key.values.values), list(range(len(key.values.values)))],
        )
    labels = ", ".join(
        f"coalesce(rank_{position}.position, {len(key.values.values)}) AS group_{position}"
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
    groups = ", ".join(f"group_{position}" for position in range(len(described)))
    combined = _SPLIT_BY_SIGN if query.split_by_sign else _COMBINED_BY[query.aggregate]
    return connection.execute(
        f"WITH labelled AS (SELECT held.value, {labels} FROM {filtered} AS held {joins}"
        f"{f' WHERE {kept}' if kept else ''}) "
        f"SELECT {groups}, {combined} FROM labelled GROUP BY {groups}",
        parameters,
    ).fetchall()


def _build_series(
    described: Sequence[_DescribedKey], rows: Sequence[tuple[Any, ...]]
) -> tuple[GroupedSeries, ...]:
    length = described[0].length
    count = len(described)
    values: defaultdict[tuple[int, ...], list[float | None]] = defaultdict(lambda: [None] * length)
    negative: defaultdict[tuple[int, ...], list[float | None]] = defaultdict(
        lambda: [None] * length
    )
    for row in rows:
        groups = tuple(int(position) for position in row[1:count])
        values[groups][row[0]] = row[count]
        if len(row) > count + 1:
            negative[groups][row[0]] = row[count + 1]
    return tuple(
        GroupedSeries(
            groups,
            tuple(values[groups]),
            tuple(negative[groups]) if groups in negative else None,
        )
        for groups in sorted(values)
    )
