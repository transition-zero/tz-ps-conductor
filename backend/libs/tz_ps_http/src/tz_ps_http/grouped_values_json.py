"""The JSON body of a value query, written from the answer's arrays so that a long answer
makes no Python object for each number. It matches what
``schemas.GroupedValues`` writes."""

from __future__ import annotations

import json
from collections.abc import Sequence
from dataclasses import asdict, replace

import numpy as np
import numpy.typing as npt
import orjson
from tz_ps_models import GroupedSeries, GroupedValues, NumberRow

from tz_ps_http import schemas

_NUMBER_WIDTH = 25
"""Bytes for the longest float64 numpy writes, such as ``-1.2345678901234567e-308``."""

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
    negative = _NULL if series.negative is None else _serialize_numbers(series.negative)
    return (
        b'{"groups":'
        + json.dumps(list(series.groups), separators=(",", ":")).encode()
        + b',"values":'
        + _serialize_numbers(series.values)
        + b',"negative":'
        + negative
        + b"}"
    )


def _serialize_numbers(values: Sequence[float | None]) -> bytes:
    if isinstance(values, NumberRow):
        return _serialize_number_array(values.numbers, values.held)
    held = np.asarray([value is not None for value in values], dtype=np.bool_)
    numbers = np.asarray([0.0 if value is None else value for value in values], dtype=np.float64)
    return _serialize_number_array(numbers, held)


def _serialize_number_array(numbers: npt.NDArray[np.float64], held: npt.NDArray[np.bool_]) -> bytes:
    """A gap is null, and a non-finite number takes the spelling ``ExtendedFloat`` gives it.

    orjson writes a row with no non-finite number straight from its array, as Python's
    ``repr`` writes each number; numpy's own shortest form costs about ten times as much."""
    if len(numbers) == 0:
        return b"[]"
    if np.isfinite(numbers[held]).all():
        gapped = np.where(held, numbers, np.nan)
        return orjson.dumps(gapped, option=orjson.OPT_SERIALIZE_NUMPY)
    text = np.asarray(numbers, dtype=np.float64).astype(f"S{_NUMBER_WIDTH}")
    text[held & np.isnan(numbers)] = b'"NaN"'
    text[held & (numbers == np.inf)] = b'"Infinity"'
    text[held & (numbers == -np.inf)] = b'"-Infinity"'
    text[~held] = _NULL
    grid = np.zeros((len(text), _NUMBER_WIDTH + 1), dtype=np.uint8)
    grid[:, :_NUMBER_WIDTH] = text.view(np.uint8).reshape(len(text), _NUMBER_WIDTH)
    grid[:, _NUMBER_WIDTH] = ord(",")
    joined: bytes = grid[grid != 0].tobytes()
    return b"[" + joined[:-1] + b"]"
