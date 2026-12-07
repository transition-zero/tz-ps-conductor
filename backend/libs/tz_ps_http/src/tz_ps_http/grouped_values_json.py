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


def write_grouped_values_json(grouped: GroupedValues) -> bytes:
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
    assert len(parts) == len(fills) + 1, "one empty series list for each series to write"
    written = [parts[0]]
    for series, rest in zip(fills, parts[1:], strict=True):
        written.extend((b'"series":', _write_series_list(series), rest))
    return b"".join(written)


def write_problem_json(problem: schemas.Error) -> bytes:
    return problem.model_dump_json(exclude_unset=True).encode()


def write_results_json(version_id: str, results: Sequence[tuple[bytes, bytes]]) -> bytes:
    """``results`` holds each result's written values and problem, ``null`` for the absent."""
    members = [
        b'{"grouped_values":' + values + b',"problem":' + problem + b"}"
        for values, problem in results
    ]
    return (
        b'{"version_id":'
        + json.dumps(version_id).encode()
        + b',"results":['
        + b",".join(members)
        + b"]}"
    )


def _write_series_list(series: Sequence[GroupedSeries]) -> bytes:
    return b"[" + b",".join(_write_series(one) for one in series) + b"]"


def _write_series(series: GroupedSeries) -> bytes:
    negative = _NULL if series.negative is None else _write_numbers(series.negative)
    return (
        b'{"groups":'
        + json.dumps(list(series.groups), separators=(",", ":")).encode()
        + b',"values":'
        + _write_numbers(series.values)
        + b',"negative":'
        + negative
        + b"}"
    )


def _write_numbers(values: Sequence[float | None]) -> bytes:
    if isinstance(values, NumberRow):
        return _write_number_array(values.numbers, values.held)
    held = np.asarray([value is not None for value in values], dtype=np.bool_)
    numbers = np.asarray([0.0 if value is None else value for value in values], dtype=np.float64)
    return _write_number_array(numbers, held)


def _write_number_array(numbers: npt.NDArray[np.float64], held: npt.NDArray[np.bool_]) -> bytes:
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
