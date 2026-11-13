from __future__ import annotations

from dataclasses import dataclass

import pytest
from tz_ps_models import GroupOrderError, ParameterGroup, build_group_order


@dataclass(frozen=True)
class _Row:
    name: str
    group: ParameterGroup | None
    is_input: bool = True
    paired_input: str | None = None


def _order(rows: list[_Row]) -> list[str]:
    return [
        row.name
        for row in build_group_order(
            rows,
            name=lambda r: r.name,
            is_input=lambda r: r.is_input,
            group=lambda r: r.group,
            paired_input=lambda r: r.paired_input,
        )
    ]


def test_rows_come_in_group_order_with_inputs_in_declared_order() -> None:
    # Arrange
    rows = [
        _Row("cost", ParameterGroup.COSTS),
        _Row("b", ParameterGroup.BASICS),
        _Row("cap", ParameterGroup.CAPACITY),
        _Row("a", ParameterGroup.BASICS),
    ]

    # Act / Assert
    assert _order(rows) == ["b", "a", "cap", "cost"]


def test_a_paired_output_follows_its_input_and_an_unpaired_output_comes_last() -> None:
    # Arrange
    rows = [
        _Row("loose", ParameterGroup.CAPACITY, is_input=False),
        _Row("cap_opt", ParameterGroup.CAPACITY, is_input=False, paired_input="cap"),
        _Row("cap", ParameterGroup.CAPACITY),
        _Row("cap_min", ParameterGroup.CAPACITY),
    ]

    # Act / Assert
    assert _order(rows) == ["cap", "cap_opt", "cap_min", "loose"]


def test_a_row_without_a_group_is_refused() -> None:
    # Act / Assert
    with pytest.raises(GroupOrderError, match="orphan"):
        _order([_Row("orphan", None)])


def test_a_rank_orders_the_inputs_of_a_group_and_leaves_pairs_after_their_input() -> None:
    # Arrange
    rows = [
        _Row("a", ParameterGroup.CAPACITY),
        _Row("a_out", ParameterGroup.CAPACITY, is_input=False, paired_input="a"),
        _Row("b", ParameterGroup.CAPACITY),
    ]
    rank = {"b": 0, "a": 1}

    # Act
    ordered = build_group_order(
        rows,
        name=lambda r: r.name,
        is_input=lambda r: r.is_input,
        group=lambda r: r.group,
        paired_input=lambda r: r.paired_input,
        rank=lambda r: rank.get(r.name, -1),
    )

    # Assert
    assert [r.name for r in ordered] == ["b", "a", "a_out"]


def test_a_paired_output_whose_input_is_absent_is_refused() -> None:
    # Arrange
    rows = [_Row("cap_opt", ParameterGroup.CAPACITY, is_input=False, paired_input="cap")]

    # Act / Assert
    with pytest.raises(GroupOrderError, match="not among the rows"):
        _order(rows)
