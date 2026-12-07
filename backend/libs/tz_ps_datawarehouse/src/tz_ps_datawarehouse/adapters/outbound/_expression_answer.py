"""The rows a compiled aggregate answers, read the same way by every backend."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, TypeAlias

import numpy as np
import numpy.typing as npt
from tz_ps_expression_sql import (
    ANSWER_COLUMN,
    COUNT_COLUMN,
    GROUP_COLUMN,
    HELD_COLUMN,
    NEGATIVE_COLUMN,
    TIMESTEP_COLUMN,
    AggregatePlan,
    AggregateStatement,
)
from tz_ps_models import DivisionByZeroError

from tz_ps_datawarehouse.errors import AggregateOutOfMemoryError
from tz_ps_datawarehouse.warehouse import AggregateCells

if TYPE_CHECKING:
    import duckdb


@dataclass(frozen=True)
class AggregateAnswer:
    """``cells`` holds what the plan answered. ``zero_divisors`` names each division that
    met a zero divisor among the cells it covered."""

    cells: AggregateCells
    zero_divisors: tuple[str, ...]


Columns: TypeAlias = Mapping[str, Any]
"""One array for each answered column. DuckDB answers a masked array for a column that
holds a null, and a packed one for a column that holds none."""


def read_aggregate_columns(
    connection: duckdb.DuckDBPyConnection, statement: AggregateStatement
) -> Columns:
    """One packed array for each column the statement answers, so no answered number
    becomes a Python object: one row of six boxed values measured 164 bytes, against 25 for
    the same number in the arrays a caller scatters it into.

    A formula whose two values both vary over time joins them on the component and the
    timestep, and that join is what a small memory cap stops. The refusal reaches the caller
    as an error of this package, so it can answer a problem rather than a 500."""
    import duckdb

    try:
        return connection.execute(statement.sql, list(statement.parameters)).fetchnumpy()
    except duckdb.OutOfMemoryException as error:
        raise AggregateOutOfMemoryError(str(error)) from error


def build_aggregate_answer(statement: AggregateStatement, found: Columns) -> AggregateAnswer:
    """A grouped plan that holds no cell answers one row whose ``is_held`` is null, because
    the divisor flags lead the statement and must reach the caller whatever the formula
    held. That row is no cell, so every column drops it."""
    held, kept = _read_flags(found[HELD_COLUMN])
    return AggregateAnswer(
        _build_cells(found, held & kept, kept),
        tuple(
            alias for alias in statement.divisor_columns if bool(_read_flags(found[alias])[0].any())
        ),
    )


def _build_cells(
    found: Columns, is_held: npt.NDArray[np.bool_], kept: npt.NDArray[np.bool_]
) -> AggregateCells:
    values, has_value = _read_numbers(found[ANSWER_COLUMN])
    return AggregateCells(
        group=_read_axis(found[GROUP_COLUMN], kept),
        timestep=_read_axis(found[TIMESTEP_COLUMN], kept),
        values=np.where(is_held[kept] & has_value[kept], values[kept], 0.0),
        is_held=is_held[kept],
        counts=np.asarray(found[COUNT_COLUMN], dtype=np.int64)[kept],
        negative=_read_split(found.get(NEGATIVE_COLUMN), kept),
    )


def _read_split(
    column: npt.NDArray[Any] | None, kept: npt.NDArray[np.bool_]
) -> npt.NDArray[np.float64] | None:
    """A plan that does not split by sign answers null in every row, and the caller reads
    None for it rather than a column of zeros."""
    if column is None:
        return None
    numbers, present = _read_numbers(column)
    if not present[kept].any():
        return None
    return numbers[kept]


def _read_axis(
    column: npt.NDArray[Any], kept: npt.NDArray[np.bool_]
) -> npt.NDArray[np.int64] | None:
    """An axis the answer does not hold is null in every row, and the caller reads None for
    it rather than a column of zeros. An index stays an index here: reading it as a flag
    would make every index above the first read as one."""
    if isinstance(column, np.ma.MaskedArray):
        present = ~np.ma.getmaskarray(column)
        numbers = np.asarray(column.filled(0), dtype=np.int64)
    else:
        numbers = np.asarray(column, dtype=np.int64)
        present = np.ones(numbers.shape[0], dtype=np.bool_)
    if not present[kept].any():
        return None
    return numbers[kept]


def _read_flags(column: npt.NDArray[Any]) -> tuple[npt.NDArray[np.bool_], npt.NDArray[np.bool_]]:
    """The column as flags, and which of its rows hold a value at all. A column with no null
    arrives packed, and one with a null arrives masked, so both forms are read here."""
    if isinstance(column, np.ma.MaskedArray):
        present = ~np.ma.getmaskarray(column)
        return np.asarray(column.filled(False), dtype=np.bool_), present
    found = np.asarray(column)
    return found.astype(np.bool_), np.ones(found.shape[0], dtype=np.bool_)


def _read_numbers(
    column: npt.NDArray[Any],
) -> tuple[npt.NDArray[np.float64], npt.NDArray[np.bool_]]:
    """The column as numbers, and which of its rows hold one."""
    if isinstance(column, np.ma.MaskedArray):
        present = ~np.ma.getmaskarray(column)
        return np.asarray(column.filled(0.0), dtype=np.float64), present
    found = np.asarray(column, dtype=np.float64)
    return found, np.ones(found.shape[0], dtype=np.bool_)


def validate_no_zero_divisor(plan: AggregatePlan, answer: AggregateAnswer) -> None:
    """Raises DivisionByZeroError for the first division that met a zero divisor, at the
    position of its operator in the formula's text, as the engine does."""
    if not answer.zero_divisors:
        return
    found = next(divisor for divisor in plan.divisors if divisor.alias == answer.zero_divisors[0])
    raise DivisionByZeroError(found.position, found.end)
