"""One figure for each group, worked out by one statement over the values a version holds.

The caller names the group of each component, and reads back the figure, the cells behind
it and the part of it below zero. The numbers each test states come from the version in
``conftest``: ``p_max_pu`` is 1, 1, 0.5, 1 for g0 and 0.25, 0.5, 1, 1 for g2; g1 stores a
series of nothing but gaps and holds no cell; and g3 stores no series, so it takes its one
number, 0.8, at every timestep.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import TYPE_CHECKING, Any

import pytest
from tz_ps_expression_sql import (
    AggregatePlan,
    build_aggregate_plan,
    build_aggregate_statement,
    build_grouped_plan,
)
from tz_ps_expressions import parse_derived_value

from .conftest import BothPaths, ConformanceSource

if TYPE_CHECKING:
    import duckdb

_BY_CARRIER = (0, 1, 2, 2)
"""g0 is gas, g1 is coal, and g2 and g3 are both wind."""

_CARRIERS = 3


def _build_grouped_plan(
    source: ConformanceSource,
    text: str,
    aggregate: str,
    *,
    is_split_by_sign: bool = False,
    codes: tuple[int, ...] = _BY_CARRIER,
    count: int = _CARRIERS,
) -> AggregatePlan:
    plan = build_aggregate_plan(parse_derived_value(text), source)
    assert isinstance(plan, AggregatePlan), plan
    return build_grouped_plan(plan, aggregate, codes, count, is_split_by_sign=is_split_by_sign)


def _build_rows(
    source: ConformanceSource,
    connection: duckdb.DuckDBPyConnection,
    text: str,
    aggregate: str,
    *,
    is_split_by_sign: bool = False,
    codes: tuple[int, ...] = _BY_CARRIER,
    count: int = _CARRIERS,
) -> list[tuple[Any, ...]]:
    grouped = _build_grouped_plan(
        source, text, aggregate, is_split_by_sign=is_split_by_sign, codes=codes, count=count
    )
    return sorted(BothPaths(source, connection).read_rows(grouped))


def test_a_fallback_is_added_up_for_each_group_rather_than_read_at_every_timestep(
    source: ConformanceSource,
) -> None:
    """g3 stores no series and reads 0.8 at every timestep, so its part of its group's sum
    is the same at every timestep. One row for each group carries that part, in place of one
    row for g3 at each timestep."""
    # Arrange
    plan = _build_grouped_plan(source, "Generator.p_max_pu", "sum")
    leaf = plan.stored[0]

    # Act
    sql = build_aggregate_statement(plan).sql

    # Assert
    assert f"{leaf.alias}_static AS (" in sql
    assert f"FROM {leaf.fallback} CROSS JOIN" not in sql


def test_a_cell_that_reads_a_second_value_over_time_keeps_the_fallback_at_every_timestep(
    source: ConformanceSource,
) -> None:
    """``Generator.p`` holds its own number at each timestep, so g3's one ``p_max_pu`` must
    meet it there, and only a row at each timestep lines the two up."""
    # Arrange
    plan = _build_grouped_plan(source, "Generator.p_max_pu * Generator.p", "sum")
    fallbacks = [leaf.fallback for leaf in plan.stored if leaf.fallback is not None]
    assert fallbacks, plan

    # Act
    sql = build_aggregate_statement(plan).sql

    # Assert
    assert all(f"FROM {fallback} CROSS JOIN" in sql for fallback in fallbacks)
    assert "_static AS (" not in sql


def test_a_group_answers_the_sum_of_its_components_and_the_cells_behind_it(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> None:
    """Each group answers one row per timestep, and the coal group none at all: g1 holds no
    cell, so no row of the statement names it."""
    # Act
    rows = _build_rows(source, connection, "Generator.p_max_pu", "sum")

    # Assert
    assert [(group, step, value, count) for group, step, value, _, count, _ in rows] == [
        (0, 0, 1.0, 1),
        (0, 1, 1.0, 1),
        (0, 2, 0.5, 1),
        (0, 3, 1.0, 1),
        (2, 0, 1.05, 2),
        (2, 1, 1.3, 2),
        (2, 2, 1.8, 2),
        (2, 3, 1.8, 2),
    ]


def test_a_mean_of_a_group_divides_the_sum_it_answers_by_the_cells_it_counted(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> None:
    """A mean takes the sum, because a caller that folds two of these groups into one
    divides by the cells of both and not by the two means."""
    # Act
    rows = _build_rows(source, connection, "Generator.p_max_pu", "sum")

    # Assert
    assert [(value / count) for _, _, value, _, count, _ in rows] == [
        1.0,
        1.0,
        0.5,
        1.0,
        0.525,
        0.65,
        0.9,
        0.9,
    ]


def test_a_group_answers_the_part_of_its_figure_below_zero(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> None:
    """``p_max_pu - 0.6`` is below zero for g0 at the third timestep and for g2 at the
    first two. The whole figure stays in the answer, so the two fold together however many
    groups a caller puts into one."""
    # Act
    rows = _build_rows(source, connection, "Generator.p_max_pu - 0.6", "sum", is_split_by_sign=True)

    # Assert
    assert [(group, step) for group, step, *_ in rows] == [
        (0, 0),
        (0, 1),
        (0, 2),
        (0, 3),
        (2, 0),
        (2, 1),
        (2, 2),
        (2, 3),
    ]
    assert [value for _, _, value, _, _, _ in rows] == pytest.approx(
        [0.4, 0.4, -0.1, 0.4, -0.15, 0.1, 0.6, 0.6]
    )
    assert [negative for *_, negative in rows] == pytest.approx(
        [0.0, 0.0, -0.1, 0.0, -0.35, -0.1, 0.0, 0.0]
    )


def test_a_count_answers_how_many_components_of_a_group_hold_a_cell(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> None:
    """A component counts once however many of its timesteps hold a cell, so a count
    answers one row per group and none over time."""
    # Act
    rows = _build_rows(source, connection, "Generator.p_max_pu", "count")

    # Assert
    assert [(group, step, value) for group, step, value, _, _, _ in rows] == [
        (0, None, 1.0),
        (2, None, 2.0),
    ]


def test_a_formula_with_no_component_axis_answers_one_group(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> None:
    """Every reference names one component here, so the formula answers one value the whole
    network shares. g0's bus is north, whose price is 30, 45, 0 and 60."""
    # Act
    rows = _build_rows(source, connection, "Bus['north'].marginal_price", "sum", codes=(), count=1)

    # Assert
    assert [(group, step, value) for group, step, value, _, _, _ in rows] == [
        (0, 0, 30.0),
        (0, 1, 45.0),
        (0, 2, 0.0),
        (0, 3, 60.0),
    ]


def test_a_group_that_holds_no_cell_answers_no_row(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> None:
    """g1 is the only coal generator and holds no cell, so the caller reads its group as a
    gap rather than as a zero."""
    # Act
    rows = _build_rows(source, connection, "Generator.p_max_pu", "sum")

    # Assert
    assert {group for group, *_ in rows} == {0, 2}


_OVER_COMPONENTS = [
    pytest.param(
        "mean(opex(Generator), over=components)",
        [312.5, 925.0, 37.5, 200.0],
        id="the-generators",
    ),
    pytest.param(
        "mean(opex(), over=components)",
        [129.2, 374.8, 20.4, 86.0],
        id="every-component-type",
    ),
    pytest.param(
        "mean(opex(Generator) * 2, over=components)",
        [625.0, 1850.0, 75.0, 400.0],
        id="beside-a-number",
    ),
]


@pytest.mark.parametrize(("text", "expected"), _OVER_COMPONENTS)
def test_a_mean_over_the_components_of_opex_answers_one_value_for_each_timestep(
    text: str,
    expected: list[float],
    source: ConformanceSource,
    connection: duckdb.DuckDBPyConnection,
) -> None:
    """``opex`` charges a start-up once, and a mean reads that part, so this shape was
    refused. The reduction leaves the time axis, so the statement answers one group.
    """
    # Act
    rows = _build_rows(source, connection, text, "sum", codes=(), count=1)

    # Assert
    assert [value for _, _, value, _, _, _ in rows] == expected


def test_a_where_of_two_named_components_answers_the_branch_its_condition_picks(
    read_statement: Callable[[str], tuple[float | None, bool]],
) -> None:
    """Neither branch holds a row of its own, because each reads one named component's
    series, so neither may lead the statement. g1's series holds nothing, so a statement
    led by g1 answers nothing at every timestep, where the condition picks g2 at all of
    them. The answer must therefore be g2's own mean."""
    # Act
    held = read_statement("mean(where(1 > 2, Generator['g1'].p_max_pu, Generator['g2'].p_max_pu))")

    # Assert
    assert held == (0.75, True)
    assert held == read_statement("mean(Generator['g2'].p_max_pu)")
