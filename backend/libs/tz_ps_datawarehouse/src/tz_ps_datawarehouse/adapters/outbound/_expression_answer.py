"""The rows a compiled aggregate answers, read the same way by every backend."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from tz_ps_expression_sql import AggregatePlan, AggregateStatement
from tz_ps_models import DivisionByZeroError

from tz_ps_datawarehouse.errors import AggregateOutOfMemoryError
from tz_ps_datawarehouse.warehouse import AggregateCell

if TYPE_CHECKING:
    import duckdb

_FIXED_COLUMNS = 6
"""``group_index``, ``timestep_index``, ``answer``, ``is_held``, ``cell_count`` and
``negative`` lead every row, and the divisor flags follow them."""


@dataclass(frozen=True)
class AggregateAnswer:
    """``cells`` holds what the plan answered. ``zero_divisors`` names each division that
    met a zero divisor among the cells it covered."""

    cells: tuple[AggregateCell, ...]
    zero_divisors: tuple[str, ...]


def read_aggregate_rows(
    connection: duckdb.DuckDBPyConnection, statement: AggregateStatement
) -> Sequence[Sequence[Any]]:
    """A formula whose two values both vary over time joins them on the component and the
    timestep, and that join is what a small memory cap stops. The caller answers such a
    formula another way, so the refusal reaches it as an error of this package."""
    import duckdb

    try:
        return connection.execute(statement.sql, list(statement.parameters)).fetchall()
    except duckdb.OutOfMemoryException as error:
        raise AggregateOutOfMemoryError(str(error)) from error


def build_aggregate_answer(
    statement: AggregateStatement, found: Sequence[Sequence[Any]]
) -> AggregateAnswer:
    """A grouped plan that holds no cell answers one row whose ``is_held`` is null, because
    the divisor flags lead the statement and must reach the caller whatever the formula
    held. That row is no cell."""
    return AggregateAnswer(
        tuple(_build_cell(row) for row in found if row[3] is not None),
        tuple(
            alias
            for position, alias in enumerate(statement.divisor_columns, start=_FIXED_COLUMNS)
            if any(bool(row[position]) for row in found)
        ),
    )


def _build_cell(row: Sequence[Any]) -> AggregateCell:
    group, timestep, value, is_held, cell_count, negative = row[:_FIXED_COLUMNS]
    return AggregateCell(
        None if group is None else int(group),
        None if timestep is None else int(timestep),
        float(value) if bool(is_held) and value is not None else None,
        bool(is_held),
        int(cell_count),
        None if negative is None else float(negative),
    )


def validate_no_zero_divisor(plan: AggregatePlan, answer: AggregateAnswer) -> None:
    """Raises DivisionByZeroError for the first division that met a zero divisor, at the
    position of its operator in the formula's text, as the engine does."""
    if not answer.zero_divisors:
        return
    found = next(divisor for divisor in plan.divisors if divisor.alias == answer.zero_divisors[0])
    raise DivisionByZeroError(found.position, found.end)
