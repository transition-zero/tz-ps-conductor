from __future__ import annotations

import numpy as np
from tz_ps_datawarehouse.adapters.outbound._expression_answer import build_aggregate_answer
from tz_ps_expression_sql import (
    ANSWER_COLUMN,
    COUNT_COLUMN,
    GROUP_COLUMN,
    HELD_COLUMN,
    NEGATIVE_COLUMN,
    TIMESTEP_COLUMN,
    AggregateStatement,
)

_STATEMENT = AggregateStatement("", (), ())


def _build_columns(negative: np.ndarray) -> dict[str, np.ndarray]:
    """One row of a plan with its own reduction: no group and no timestep."""
    absent = np.ma.masked_all(1, dtype=np.int64)
    return {
        GROUP_COLUMN: absent,
        TIMESTEP_COLUMN: absent,
        ANSWER_COLUMN: np.array([-2.0]),
        HELD_COLUMN: np.array([True]),
        COUNT_COLUMN: np.array([3]),
        NEGATIVE_COLUMN: negative,
    }


def test_an_answer_with_no_sign_split_holds_no_negative_part() -> None:
    # Act
    cell = build_aggregate_answer(
        _STATEMENT, _build_columns(np.ma.masked_all(1, dtype=np.float64))
    ).cells.read_one()

    # Assert
    assert cell.negative is None


def test_a_sign_split_of_zero_keeps_its_zero() -> None:
    # Act
    cell = build_aggregate_answer(_STATEMENT, _build_columns(np.array([0.0]))).cells.read_one()

    # Assert
    assert cell.negative == 0.0
