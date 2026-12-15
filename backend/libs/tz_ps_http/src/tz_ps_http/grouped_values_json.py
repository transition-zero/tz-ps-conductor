"""The JSON body of a value query, written from the answer's arrays so that a long answer
makes no Python object for each number. It matches what
``schemas.GroupedValues`` writes."""

from __future__ import annotations

import json
from collections.abc import Sequence
from dataclasses import asdict, replace

from tz_ps_models import GroupedSeries, GroupedValues
from tz_ps_models.json_numbers import serialize_json_number_row

from tz_ps_http import schemas

_SERIES_SLOT = b'"series":[]'

_NULL = b"null"


def serialize_grouped_values(grouped: GroupedValues) -> bytes:
    """``schemas.GroupedValues`` writes every field but the series, and each empty series
    list it writes is then filled in order: the answer's own, then each column's."""
    bare = replace(
        grouped,
        series=(),
        columns=tuple(replace(column, series=()) for column in grouped.columns),
    )
    text = schemas.GroupedValues.model_validate(asdict(bare)).model_dump_json().encode()
    parts = text.split(_SERIES_SLOT)
    fills = [grouped.series, *(column.series for column in grouped.columns)]
    assert len(parts) == len(fills) + 1, "one empty series list for each series to serialize"
    written = [parts[0]]
    for series, rest in zip(fills, parts[1:], strict=True):
        written.extend((b'"series":', _serialize_series_list(series), rest))
    return b"".join(written)


def _serialize_series_list(series: Sequence[GroupedSeries]) -> bytes:
    return b"[" + b",".join(_serialize_series(one) for one in series) + b"]"


def _serialize_series(series: GroupedSeries) -> bytes:
    negative = _NULL if series.negative is None else serialize_json_number_row(series.negative)
    return (
        b'{"groups":'
        + json.dumps(list(series.groups), separators=(",", ":")).encode()
        + b',"values":'
        + serialize_json_number_row(series.values)
        + b',"negative":'
        + negative
        + b"}"
    )
