from __future__ import annotations

from dataclasses import dataclass

import pytest
from tz_ps_models import ParameterGroup, build_group_order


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
    with pytest.raises(ValueError, match="orphan"):
        _order([_Row("orphan", None)])
