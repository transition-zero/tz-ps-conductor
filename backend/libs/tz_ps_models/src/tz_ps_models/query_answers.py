from __future__ import annotations

import hashlib
import json
from typing import Final

from tz_ps_models.grouped_values import (
    FilterCondition,
    GroupedSeries,
    GroupedValues,
    GroupLimit,
    TimeWindow,
    ValueFilter,
    ValueQuery,
)

MAX_STORED_ANSWER_NUMBERS: Final = 250_000
"""The most numbers, over every series and column, that one stored answer holds."""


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
