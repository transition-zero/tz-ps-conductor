from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping, Sequence
from typing import Any, Final

import orjson

from tz_ps_models.float_array import NON_FINITE_BY_SPELLING
from tz_ps_models.grouped_values import (
    Aggregate,
    FilterCondition,
    GroupedColumn,
    GroupedSeries,
    GroupedValues,
    GroupKey,
    GroupLimit,
    OverTime,
    ReducedTime,
    TimeWindow,
    ValueFilter,
    ValueQuery,
)
from tz_ps_models.json_numbers import serialize_json_number_row
from tz_ps_models.network import NetworkRecord, build_version_revision
from tz_ps_models.version import VersionId

ANSWER_FORMAT: Final = 1
"""Raise this on any change to ``GroupedValues`` or to the stored codec below. A stored
answer under another format reads as nothing, so every stored answer is worked out again.

**Raise it on a change to how an answer is worked out as well**, such as a fix to a
built-in, to the expression language or to the warehouse's grouping. ``build_answer_key``
digests the version and the query, neither of which that kind of fix moves, so a version
that already holds answers would serve the old numbers for ever."""

MAX_STORED_ANSWER_NUMBERS: Final = 250_000
"""The most numbers, over every series and column, that one stored answer holds."""


def build_answer_key(record: NetworkRecord, query: ValueQuery, run_values_revision: str) -> str:
    """The key one version's stored answer of ``query`` is held under.

    It digests three parts, and each one keeps a reader away from numbers that are not its
    own. The version revision parts two networks created under one name, because a
    PostgreSQL warehouse gives the second one the version ids of the first. The run values
    revision parts the values before a measures write from the values after it, because that
    write keeps the version and its id. The query parts two formulas of one version.
    """
    parts = f"{build_version_revision(record)}\n{run_values_revision}\n{hash_value_query(query)}"
    return hashlib.sha256(parts.encode()).hexdigest()


def hash_value_query(query: ValueQuery) -> str:
    canonical = json.dumps(_serialize_query(query), sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode()).hexdigest()


def calculate_answer_numbers(grouped: GroupedValues) -> int:
    every_series = (
        *grouped.series,
        *(each for column in grouped.columns for each in column.series),
    )
    return sum(_calculate_series_numbers(each) for each in every_series)


def is_storable_answer(grouped: GroupedValues) -> bool:
    return calculate_answer_numbers(grouped) <= MAX_STORED_ANSWER_NUMBERS


def serialize_grouped_values_for_storage(grouped: GroupedValues) -> str:
    stored = {"format": ANSWER_FORMAT, "answer": _serialize_answer(grouped)}
    return orjson.dumps(stored).decode()


def parse_stored_grouped_values(held: str) -> GroupedValues | None:
    try:
        stored = json.loads(held)
        if not isinstance(stored, dict) or not _is_answer_format(stored.get("format")):
            return None
        return _parse_answer(stored["answer"])
    except (ValueError, KeyError, TypeError, RecursionError):
        return None


def is_readable_stored_answer(held: str) -> bool:
    """Whether a reader gets an answer out of ``held``. A text an earlier ``ANSWER_FORMAT``
    wrote reads as nothing, so a caller that counts the answers a version holds must not
    count it."""
    try:
        stored = json.loads(held)
    except ValueError:
        return False
    return isinstance(stored, dict) and _is_answer_format(stored.get("format"))


def _is_answer_format(held: object) -> bool:
    return type(held) is int and held == ANSWER_FORMAT


def _calculate_series_numbers(series: GroupedSeries) -> int:
    return len(series.values) + (0 if series.negative is None else len(series.negative))


def _serialize_query(query: ValueQuery) -> dict[str, object]:
    return {
        "expression": query.expression,
        "group_by": list(query.group_by),
        "aggregate": query.aggregate.value,
        "over_time": None if query.over_time is None else query.over_time.value,
        "time": _serialize_window(query.time),
        "limits": [[key, _serialize_limit(query.limits[key])] for key in sorted(query.limits)],
        "split_by_sign": query.split_by_sign,
        "filter": None if query.filter is None else _serialize_filter(query.filter),
        "page_conditions": [_serialize_condition(each) for each in query.page_conditions],
        "expressions": list(query.expressions),
    }


def _serialize_window(window: TimeWindow) -> dict[str, object]:
    starts = window.bucket_starts
    return {
        "offset": window.offset,
        "limit": window.limit,
        "bucket_starts": None if starts is None else list(starts),
    }


def _serialize_limit(limit: GroupLimit) -> dict[str, object]:
    return {"count": limit.count, "other": limit.other}


def _serialize_filter(value_filter: ValueFilter) -> dict[str, object]:
    return {
        "component_type": value_filter.component_type,
        "match": value_filter.match.value,
        "conditions": [_serialize_condition(each) for each in value_filter.conditions],
    }


def _serialize_condition(condition: FilterCondition) -> dict[str, object]:
    return {
        "key": condition.key,
        "operator": condition.operator.value,
        "values": list(condition.values),
    }


def _serialize_answer(grouped: GroupedValues) -> dict[str, object]:
    return {
        "version_id": str(grouped.version_id),
        "results_run_id": grouped.results_run_id,
        "expression": grouped.expression,
        "unit": grouped.unit,
        "varies_over_time": grouped.varies_over_time,
        "component_types": list(grouped.component_types),
        "aggregate": grouped.aggregate.value,
        "time": _serialize_reduced_time(grouped.time),
        "keys": [_serialize_group_key(each) for each in grouped.keys],
        "series": [_serialize_series(each) for each in grouped.series],
        "ignored_page_keys": list(grouped.ignored_page_keys),
        "columns": [_serialize_column(each) for each in grouped.columns],
    }


def _serialize_reduced_time(time: ReducedTime | None) -> dict[str, object] | None:
    if time is None:
        return None
    return {
        "offset": time.offset,
        "limit": time.limit,
        "reduced_by": time.reduced_by.value,
        "starts": None if time.starts is None else list(time.starts),
    }


def _serialize_group_key(key: GroupKey) -> dict[str, object]:
    return {
        "by": key.by,
        "values": list(key.values),
        "total": key.total,
        "has_other": key.has_other,
    }


def _serialize_series(series: GroupedSeries) -> dict[str, object]:
    return {
        "groups": list(series.groups),
        "values": _serialize_numbers(series.values),
        "negative": None if series.negative is None else _serialize_numbers(series.negative),
    }


def _serialize_numbers(numbers: Sequence[float | None]) -> orjson.Fragment:
    return orjson.Fragment(serialize_json_number_row(numbers))


def _serialize_column(column: GroupedColumn) -> dict[str, object]:
    return {
        "expression": column.expression,
        "unit": column.unit,
        "component_types": list(column.component_types),
        "series": [_serialize_series(each) for each in column.series],
        "time": _serialize_reduced_time(column.time),
    }


def _parse_answer(stored: Mapping[str, Any]) -> GroupedValues:
    return GroupedValues(
        version_id=VersionId(stored["version_id"]),
        results_run_id=stored["results_run_id"],
        expression=stored["expression"],
        unit=stored["unit"],
        varies_over_time=stored["varies_over_time"],
        component_types=tuple(stored["component_types"]),
        aggregate=Aggregate(stored["aggregate"]),
        time=_parse_reduced_time(stored["time"]),
        keys=tuple(_parse_group_key(each) for each in stored["keys"]),
        series=tuple(_parse_series(each) for each in stored["series"]),
        ignored_page_keys=tuple(stored["ignored_page_keys"]),
        columns=tuple(_parse_column(each) for each in stored["columns"]),
    )


def _parse_reduced_time(stored: Mapping[str, Any] | None) -> ReducedTime | None:
    if stored is None:
        return None
    starts = stored["starts"]
    return ReducedTime(
        offset=stored["offset"],
        limit=stored["limit"],
        reduced_by=OverTime(stored["reduced_by"]),
        starts=None if starts is None else tuple(starts),
    )


def _parse_group_key(stored: Mapping[str, Any]) -> GroupKey:
    return GroupKey(
        by=stored["by"],
        values=tuple(stored["values"]),
        total=stored["total"],
        has_other=stored["has_other"],
    )


def _parse_series(stored: Mapping[str, Any]) -> GroupedSeries:
    negative = stored["negative"]
    return GroupedSeries(
        groups=tuple(stored["groups"]),
        values=_parse_numbers(stored["values"]),
        negative=None if negative is None else _parse_numbers(negative),
    )


def _parse_numbers(stored: Sequence[object]) -> tuple[float | None, ...]:
    return tuple(_parse_number(each) for each in stored)


def _parse_number(stored: object) -> float | None:
    if stored is None:
        return None
    if isinstance(stored, str):
        return NON_FINITE_BY_SPELLING[stored]
    if isinstance(stored, bool) or not isinstance(stored, int | float):
        raise TypeError(stored)
    return float(stored)


def _parse_column(stored: Mapping[str, Any]) -> GroupedColumn:
    return GroupedColumn(
        expression=stored["expression"],
        unit=stored["unit"],
        component_types=tuple(stored["component_types"]),
        series=tuple(_parse_series(each) for each in stored["series"]),
        time=_parse_reduced_time(stored["time"]),
    )
