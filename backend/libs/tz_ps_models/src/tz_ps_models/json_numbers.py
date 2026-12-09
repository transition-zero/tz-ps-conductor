"""One row of answered numbers as JSON, written from the row's arrays so that a long answer
makes no Python object for each number."""

from __future__ import annotations

from collections.abc import Sequence

import numpy as np
import numpy.typing as npt
import orjson

from tz_ps_models.grouped_values import NumberRow

_NUMBER_WIDTH = 25
"""Bytes for the longest float64 numpy writes, such as ``-1.2345678901234567e-308``."""

_NULL = b"null"


def serialize_json_number_row(values: Sequence[float | None]) -> bytes:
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
