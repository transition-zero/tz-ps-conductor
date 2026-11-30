"""The one row a compiled aggregate answers, read the same way by every backend."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from tz_ps_expression_sql import (
    ANSWER_COLUMN,
    HELD_COLUMN,
    AggregatePlan,
    AggregateStatement,
)
from tz_ps_expressions import DivisionByZeroError


@dataclass(frozen=True)
class AggregateAnswer:
    """``value`` is None where the formula held no cell. ``zero_divisors`` names each
    division that met a zero divisor among the cells it covered."""

    value: float | None
    is_held: bool
    zero_divisors: tuple[str, ...]


def build_aggregate_answer(
    statement: AggregateStatement, found: Sequence[Sequence[Any]]
) -> AggregateAnswer:
    (row,) = found
    columns = [ANSWER_COLUMN, HELD_COLUMN, *statement.divisor_columns]
    answered = dict(zip(columns, row, strict=True))
    is_held = bool(answered[HELD_COLUMN])
    value = answered[ANSWER_COLUMN]
    return AggregateAnswer(
        float(value) if is_held and value is not None else None,
        is_held,
        tuple(name for name in statement.divisor_columns if bool(answered[name])),
    )


def validate_no_zero_divisor(plan: AggregatePlan, answer: AggregateAnswer) -> None:
    """Raises DivisionByZeroError for the first division that met a zero divisor, at the
    position of its operator in the formula's text, as the engine does."""
    if not answer.zero_divisors:
        return
    found = next(divisor for divisor in plan.divisors if divisor.alias == answer.zero_divisors[0])
    raise DivisionByZeroError(found.position, found.end)
