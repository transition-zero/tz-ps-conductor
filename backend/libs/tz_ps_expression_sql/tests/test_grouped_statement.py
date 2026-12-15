"""One figure for each group, worked out by one statement over the values a version holds.

The caller names the group of each component, and reads back the figure, the cells behind
it and the part of it below zero. The numbers each test states come from the version in
``conftest``: ``p_max_pu`` is 1, 1, 0.5, 1 for g0 and 0.25, 0.5, 1, 1 for g2; g1 stores a
series of nothing but gaps and holds no cell; and g3 stores no series, so it takes its one
number, 0.8, at every timestep.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Sequence
from dataclasses import replace
from typing import TYPE_CHECKING, Any

import pytest
from tz_ps_expression_sql import (
    AggregatePlan,
    _statement,
    build_aggregate_plan,
    build_aggregate_statement,
    build_grouped_plan,
)
from tz_ps_expressions import parse_derived_value
from tz_ps_models import DivisionByZeroError

from . import conftest
from .conftest import BUS_BY_GENERATOR, CARRIER_BY_GENERATOR, BothPaths, ConformanceSource

if TYPE_CHECKING:
    import duckdb

_BY_CARRIER = (0, 1, 2, 2)
"""g0 is gas, g1 is coal, and g2 and g3 are both wind."""

_CARRIERS = 3

_CODE_BY_CARRIER = {"gas": 0, "coal": 1, "wind": 2}


def _build_grouped_plan(
    source: ConformanceSource,
    text: str,
    aggregate: str,
    *,
    is_split_by_sign: bool = False,
    codes: tuple[int, ...] = _BY_CARRIER,
    count: int = _CARRIERS,
    over_time: str | None = None,
    window: tuple[int, int] | None = None,
) -> AggregatePlan:
    plan = build_aggregate_plan(parse_derived_value(text), source)
    assert isinstance(plan, AggregatePlan), plan
    return build_grouped_plan(
        plan,
        aggregate,
        codes,
        count,
        is_split_by_sign=is_split_by_sign,
        over_time=over_time,
        window=window,
    )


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


def test_a_group_answers_the_part_of_its_figure_below_zero(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> None:
    """``p_max_pu - 0.6`` is below zero for g0 at the third timestep and for g2 at the
    first two. The answer holds the part above zero, summed apart from the part below."""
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
        [0.4, 0.4, 0.0, 0.4, 0.2, 0.2, 0.6, 0.6]
    )
    assert [negative for *_, negative in rows] == pytest.approx(
        [0.0, 0.0, -0.1, 0.0, -0.35, -0.1, 0.0, 0.0]
    )


def test_a_nan_cell_is_in_neither_part_of_a_split(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> None:
    """g3's ``p_nom_opt`` is infinite, so its cell is a NaN, and the other three cells are
    1."""
    # Act
    rows = _build_rows(
        source,
        connection,
        "Generator.p_nom_opt - Generator.p_nom_opt + 1",
        "sum",
        is_split_by_sign=True,
        codes=(0, 0, 0, 0),
        count=1,
    )

    # Assert
    assert [(value, negative) for _, _, value, _, _, negative in rows] == [(3.0, 0.0)]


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


_FOLDED = "_static AS ("
"""What a statement holds where it reads each fallback once for each component."""


def _is_folded(plan: AggregatePlan) -> bool:
    return _FOLDED in build_aggregate_statement(plan).sql


def _read_unfolded_rows(
    source: ConformanceSource,
    connection: duckdb.DuckDBPyConnection,
    plan: AggregatePlan,
    monkeypatch: pytest.MonkeyPatch,
) -> list[tuple[Any, ...]]:
    """The rows the statement answers when it writes every fallback out at each timestep,
    which is the path every formula that cannot fold still takes."""
    with monkeypatch.context() as patched:
        patched.setattr(_statement, "_find_folded_fallback", lambda _plan: None)
        return sorted(BothPaths(source, connection).read_rows(plan))


def test_a_mean_over_time_of_each_group_reads_each_fallback_once(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> None:
    """The timesteps weigh 1, 2, 1 and 3. g0's mean is 6.5 / 7. Wind's mean at each timestep
    is g2's value and g3's 0.8 halved, 0.525, 0.65, 0.9 and 0.9, so its mean over time is
    5.425 / 7. g1 stores a series of nothing but gaps, so coal holds no cell and answers no
    row, where g1's own 0.6 would answer one."""
    # Arrange
    plan = _build_grouped_plan(source, "Generator.p_max_pu", "mean", over_time="mean")

    # Act
    rows = sorted(BothPaths(source, connection).read_rows(plan))

    # Assert
    assert _is_folded(plan)
    assert [(group, value) for group, _, value, *_ in rows] == [
        (0, pytest.approx(6.5 / 7)),
        (2, pytest.approx(5.425 / 7)),
    ]


def test_a_static_value_times_a_series_reads_each_fallback_once(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> None:
    """g3 stores no ``p_max_pu`` series and costs 10, so its cell is 8 at every timestep. g2
    costs nothing, so wind answers 8 from two cells. Gas is g0's series times 50."""
    # Arrange
    plan = _build_grouped_plan(source, "Generator.p_max_pu * Generator.marginal_cost", "sum")

    # Act
    rows = sorted(BothPaths(source, connection).read_rows(plan))

    # Assert
    assert _is_folded(plan)
    assert [(group, step, value, count) for group, step, value, _, count, _ in rows] == [
        (0, 0, 50.0, 1),
        (0, 1, 50.0, 1),
        (0, 2, 25.0, 1),
        (0, 3, 50.0, 1),
        (2, 0, 8.0, 2),
        (2, 1, 8.0, 2),
        (2, 2, 8.0, 2),
        (2, 3, 8.0, 2),
    ]


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        pytest.param("mean(Generator.p_max_pu)", 17.35 / 21, id="mean"),
        pytest.param("sum(Generator.p_max_pu)", 17.35, id="sum"),
        pytest.param("max(Generator.p_max_pu)", 1.0, id="max"),
        pytest.param("min(Generator.p_max_pu)", 0.25, id="min"),
    ],
)
def test_a_reduction_of_the_whole_formula_reads_each_fallback_once(
    text: str,
    expected: float,
    build_plan: Callable[[str], AggregatePlan],
    read_statement: Callable[[str], tuple[float | None, bool]],
) -> None:
    """Each cell counts its timestep's weight, 1, 2, 1 and 3. g0 adds 6.5 over 7, g2 adds
    5.25 over 7, and g3 reads 0.8 at every timestep, so it adds 5.6 over 7. g1 stores a
    series of nothing but gaps and adds nothing, where its own 0.6 would add 4.2."""
    # Act
    value, is_held = read_statement(text)

    # Assert
    assert _FOLDED in build_aggregate_statement(build_plan(text)).sql
    assert is_held
    assert value == pytest.approx(expected)


_FOLDED_SHAPES = [
    pytest.param(aggregate, over_time, window, id=f"{aggregate}-{over_time}-{window}")
    for aggregate, over_time in (
        ("sum", None),
        ("min", None),
        ("max", None),
        ("count", None),
        ("sum", "sum"),
        ("mean", "mean"),
        ("min", "mean"),
        ("max", "sum"),
    )
    for window in (None, (1, 3))
]

_FOLDED_FORMULAS = [
    pytest.param("Generator.p_max_pu", id="a-series"),
    pytest.param("Generator.p_max_pu * Generator.marginal_cost", id="times-a-static-value"),
    pytest.param("where(Generator.marginal_cost > 5, Generator.p_max_pu)", id="a-condition"),
    pytest.param("Generator[carrier = 'wind'].p_max_pu - 0.5", id="a-selection"),
    pytest.param("where(Generator.p_max_pu > 0.6, Generator.marginal_cost)", id="read-as-a-test"),
    # g3's solved capacity is an infinity, so its static cell is a NaN, which a minimum and
    # a maximum answer wherever they read one.
    pytest.param("Generator.p_max_pu * 0 * Generator.p_nom_opt", id="a-static-nan"),
]


def _build_codes(plan: AggregatePlan, by: str) -> tuple[list[int], int]:
    if by == "component":
        return list(range(len(plan.components))), len(plan.components)
    return [_CODE_BY_CARRIER[CARRIER_BY_GENERATOR[key.name]] for key in plan.components], _CARRIERS


@pytest.mark.parametrize("by", ["carrier", "component"])
@pytest.mark.parametrize("text", _FOLDED_FORMULAS)
@pytest.mark.parametrize(("aggregate", "over_time", "window"), _FOLDED_SHAPES)
def test_a_folded_fallback_answers_the_rows_written_out_at_every_timestep(
    text: str,
    aggregate: str,
    over_time: str | None,
    window: tuple[int, int] | None,
    by: str,
    source: ConformanceSource,
    connection: duckdb.DuckDBPyConnection,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A component that stores no series holds the same cell at every timestep, so reading
    it once must answer exactly what reading it at each timestep answers, whatever the
    aggregate, the reduction over time and the window. By carrier, wind holds g3's static
    cell beside g2's series; by component, g3 is a group of static cells alone."""
    # Arrange
    ungrouped = build_aggregate_plan(parse_derived_value(text), source)
    assert isinstance(ungrouped, AggregatePlan), ungrouped
    codes, count = _build_codes(ungrouped, by)
    plan = build_grouped_plan(
        ungrouped, aggregate, codes, count, over_time=over_time, window=window
    )
    expected = _read_unfolded_rows(source, connection, plan, monkeypatch)

    # Act
    rows = sorted(BothPaths(source, connection).read_rows(plan))

    # Assert
    assert _is_folded(plan)
    assert [row[:2] for row in rows] == [row[:2] for row in expected]
    assert [row[2:] for row in rows] == [pytest.approx(row[2:], nan_ok=True) for row in expected]


@pytest.mark.parametrize("reduction", ["sum", "mean", "max", "min"])
@pytest.mark.parametrize(
    "text",
    [
        pytest.param("Generator.p_max_pu", id="a-series"),
        pytest.param("Generator.p_max_pu * Generator.p_nom", id="a-power"),
        pytest.param("where(Generator.marginal_cost > 5, Generator.p_max_pu)", id="a-condition"),
        pytest.param("Generator.p_max_pu * 0 * Generator.p_nom_opt", id="a-static-nan"),
        pytest.param(
            "where(Generator.p_max_pu > 0.6, Generator.marginal_cost)", id="a-chosen-static-value"
        ),
    ],
)
def test_a_folded_reduction_of_the_whole_formula_answers_the_rows_written_out(
    text: str,
    reduction: str,
    source: ConformanceSource,
    connection: duckdb.DuckDBPyConnection,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    plan = build_aggregate_plan(parse_derived_value(f"{reduction}({text})"), source)
    assert isinstance(plan, AggregatePlan), plan
    expected = _read_unfolded_rows(source, connection, plan, monkeypatch)

    # Act
    rows = sorted(BothPaths(source, connection).read_rows(plan))

    # Assert
    assert _is_folded(plan)
    assert rows == [pytest.approx(row, nan_ok=True) for row in expected]


@pytest.mark.parametrize("over_time", ["sum", "mean"])
def test_a_group_of_one_static_infinity_weighed_by_nothing_once_answers_the_rows(
    over_time: str,
    source: ConformanceSource,
    connection: duckdb.DuckDBPyConnection,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """g3 alone is a group, and its static cell is an infinity. The first timestep weighs
    nothing, so a reduction over time of g3 answers what the rows written out answer."""
    # Arrange
    ungrouped = build_aggregate_plan(
        parse_derived_value("Generator.p_max_pu * Generator.p_nom_opt"), source
    )
    assert isinstance(ungrouped, AggregatePlan), ungrouped
    weighed = replace(ungrouped, weighting=(0.0, *ungrouped.weighting[1:]))
    codes, count = _build_codes(weighed, "component")
    plan = build_grouped_plan(weighed, "sum", codes, count, over_time=over_time)
    expected = _read_unfolded_rows(source, connection, plan, monkeypatch)

    # Act
    rows = sorted(BothPaths(source, connection).read_rows(plan))

    # Assert
    assert _is_folded(plan)
    assert rows == [pytest.approx(row, nan_ok=True) for row in expected]


@pytest.mark.parametrize("reduction", ["sum", "mean"])
def test_a_folded_infinity_at_a_timestep_that_weighs_nothing_answers_a_nan(
    reduction: str,
    source: ConformanceSource,
    connection: duckdb.DuckDBPyConnection,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """g3 stores no ``p_max_pu`` series and its solved capacity is an infinity, so its cell
    is an infinity at every timestep. Weighed by zero at the first, that cell is a NaN, as
    it is in the rows written out."""
    # Arrange
    text = f"{reduction}(Generator.p_max_pu * Generator.p_nom_opt)"
    weighed = build_aggregate_plan(parse_derived_value(text), source)
    assert isinstance(weighed, AggregatePlan), weighed
    plan = replace(weighed, weighting=(0.0, *weighed.weighting[1:]))
    expected = _read_unfolded_rows(source, connection, plan, monkeypatch)

    # Act
    rows = sorted(BothPaths(source, connection).read_rows(plan))

    # Assert
    assert _is_folded(plan)
    assert rows == [pytest.approx(row, nan_ok=True) for row in expected]


def test_a_whole_formula_that_is_not_a_power_keeps_its_rows(
    build_plan: Callable[[str], AggregatePlan],
) -> None:
    """A static cell's sum over time is its value times the weighting, which only a power
    takes. No formula that reads one attribute is anything else today."""
    # Arrange
    energy = replace(build_plan("mean(Generator.p_max_pu)"), hours=1)

    # Act
    is_folded = _is_folded(energy)

    # Assert
    assert not is_folded


@pytest.mark.parametrize(
    ("text", "is_split_by_sign"),
    [
        pytest.param("Generator.p_max_pu * Generator.p", False, id="a-second-series"),
        pytest.param("Generator.p_max_pu * Bus['north'].marginal_price", False, id="shared"),
        pytest.param("Generator.marginal_cost / Generator.p_max_pu", False, id="a-division"),
        pytest.param(
            "Generator.p_max_pu - mean(Generator.p_max_pu, over=time)", False, id="a-reduction"
        ),
        pytest.param("Generator.p_max_pu - 0.6", True, id="split-by-sign"),
    ],
)
def test_a_formula_whose_cells_can_change_over_time_keeps_its_rows(
    text: str, is_split_by_sign: bool, source: ConformanceSource
) -> None:
    """A second series, a value the components share at each timestep, a division that
    refuses from cells of its own, and a reduction written inside the formula can each tell
    one timestep from another. The part below zero needs the cells apart from their sum."""
    # Arrange
    plan = _build_grouped_plan(source, text, "sum", is_split_by_sign=is_split_by_sign)

    # Act
    is_folded = _is_folded(plan)

    # Assert
    assert not is_folded


def test_a_division_inside_a_reduction_refuses_a_zero_outside_the_window(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> None:
    """A reduction written inside the formula reads the whole horizon, so a zero divisor it
    reads outside the window refuses the formula, as it does with no window. g0's ``p`` is
    zero at timestep 2 and g2's at timestep 0, and the window keeps timestep 1 alone."""
    # Arrange
    text = "Generator.p + mean(Generator.p_max_pu / Generator.p, over=time)"
    ungrouped = build_aggregate_plan(parse_derived_value(text), source)
    assert isinstance(ungrouped, AggregatePlan), ungrouped
    codes = [_CODE_BY_CARRIER[CARRIER_BY_GENERATOR[key.name]] for key in ungrouped.components]
    plan = build_grouped_plan(ungrouped, "sum", codes, _CARRIERS, window=(1, 2))

    # Act / Assert
    with pytest.raises(DivisionByZeroError):
        BothPaths(source, connection).read_rows(plan)


def test_a_reduction_inside_a_branch_reads_none_of_the_branch_condition(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> None:
    """The reduction answers each component over the whole horizon, whatever the branch
    around it keeps. g0 adds 10, 60 and 15 where its ``p`` is above zero, g2 adds 40, 7.5
    and 3, and g3 adds 4 at weights 1, 2, 1 and 3. g1 holds no ``p_max_pu`` and no ``p``."""
    # Arrange
    text = "where(Generator.p_max_pu > 0, sum(where(Generator.p > 0, Generator.p), over=time), 0)"
    ungrouped = build_aggregate_plan(parse_derived_value(text), source)
    assert isinstance(ungrouped, AggregatePlan), ungrouped
    plan = build_grouped_plan(ungrouped, "sum", [0, 1, 2, 3], 4)

    # Act
    rows = sorted(BothPaths(source, connection).read_rows(plan))

    # Assert
    assert [(group, value) for group, _, value, *_ in rows] == [
        *[(0, 85.0)] * 4,
        *[(2, 50.5)] * 4,
        *[(3, 28.0)] * 4,
    ]


def test_a_division_inside_a_reduction_inside_a_branch_refuses_outside_the_window(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> None:
    """The reduction divides at every timestep, whatever the branch around it keeps, so a
    zero outside the window refuses the formula. g0's ``p`` is zero at timestep 2 and g2's
    at timestep 0, and the window keeps timestep 1 alone."""
    # Arrange
    text = (
        "where(Generator.marginal_cost > 0, mean(Generator.p_max_pu / Generator.p, over=time), 0)"
    )
    ungrouped = build_aggregate_plan(parse_derived_value(text), source)
    assert isinstance(ungrouped, AggregatePlan), ungrouped
    codes = [_CODE_BY_CARRIER[CARRIER_BY_GENERATOR[key.name]] for key in ungrouped.components]
    plan = build_grouped_plan(ungrouped, "sum", codes, _CARRIERS, window=(1, 2))

    # Act / Assert
    with pytest.raises(DivisionByZeroError):
        BothPaths(source, connection).read_rows(plan)


_SELECTED_OUTSIDE_THE_WINDOW = "where(Generator.p > 25, sum(1 / Generator.p, over=time), 0)"
"""Only g0's ``p`` of 30 at timestep 1 passes the branch, and g0's sum over time divides by
its ``p`` of 0 at timestep 2."""


def test_a_branch_outside_the_window_selects_no_division(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> None:
    """The window keeps timesteps 2 and 3, where no ``p`` passes the branch, so each
    component that holds a ``p`` answers the 0 of the other branch."""
    # Arrange
    plan = _build_grouped_plan(
        source, _SELECTED_OUTSIDE_THE_WINDOW, "sum", codes=(0, 1, 2, 3), count=4, window=(2, 4)
    )

    # Act
    rows = BothPaths(source, connection).read_rows(plan)

    # Assert
    assert sorted((group, timestep, value) for group, timestep, value, *_ in rows) == [
        (group, timestep, 0.0) for group in (0, 2, 3) for timestep in (2, 3)
    ]


def test_a_branch_inside_the_window_selects_the_division(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> None:
    # Arrange
    plan = _build_grouped_plan(
        source, _SELECTED_OUTSIDE_THE_WINDOW, "sum", codes=(0, 1, 2, 3), count=4, window=(1, 3)
    )

    # Act / Assert
    with pytest.raises(DivisionByZeroError):
        BothPaths(source, connection).read_rows(plan)


def test_a_division_outside_a_reduction_reads_the_window_alone(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> None:
    """Only a division inside the reduction reads the whole horizon. g0's ``p`` is zero at
    timestep 2, outside the window, so the division outside the reduction does not refuse.
    At timestep 1 g0 answers 100/30 + 30, g2 100/20 + 20 and g3 100/4 + 4."""
    # Arrange
    plan = _build_grouped_plan(
        source,
        "100 / Generator.p + max(Generator.p, over=time)",
        "sum",
        codes=(0, 0, 0, 0),
        count=1,
        window=(1, 2),
    )

    # Act
    rows = BothPaths(source, connection).read_rows(plan)

    # Assert
    assert [(group, value) for group, _, value, *_ in rows] == [
        (0, pytest.approx(100 / 30 + 30 + 5 + 20 + 25 + 4))
    ]


def test_a_division_beside_a_reduction_of_the_same_leaves_reads_the_window_alone(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> None:
    """The division reads the same leaves as the reduction beside it, but sits outside it.
    At timestep 1 g0 answers 1/30 + 85/7, g2 0.5/20 + 30.5/7 and g3 0.8/4 + 3.2."""
    # Arrange
    plan = _build_grouped_plan(
        source,
        "Generator.p_max_pu / Generator.p + mean(Generator.p_max_pu * Generator.p, over=time)",
        "sum",
        codes=(0, 0, 0, 0),
        count=1,
        window=(1, 2),
    )

    # Act
    rows = BothPaths(source, connection).read_rows(plan)

    # Assert
    assert [(group, value) for group, _, value, *_ in rows] == [
        (0, pytest.approx(1 / 30 + 85 / 7 + 0.5 / 20 + 30.5 / 7 + 0.8 / 4 + 3.2))
    ]


def test_a_division_inside_a_reduction_inside_a_branch_refuses_only_the_branch_cells(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> None:
    """The branch keeps g3 alone, whose ``p`` is 4 at every timestep, so the zeros of g0
    and g2 do not refuse. g3 answers 100/4 and the other three answer 0."""
    # Arrange
    text = "mean(where(Generator.marginal_cost == 10, mean(100 / Generator.p, over=time), 0))"

    # Act
    value, is_held = BothPaths(source, connection).read_statement(text)

    # Assert
    assert value == pytest.approx(25 / 4)
    assert is_held


def test_a_gap_in_the_branch_does_not_hide_a_cell_of_the_division(
    source: ConformanceSource,
    connection: duckdb.DuckDBPyConnection,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """g0's ``p_max_pu`` holds a gap at timestep 2, where its ``p`` is 0. The branch selects
    g0's sum over time at the other timesteps, and that sum still divides by the 0."""
    # Arrange
    availability = ("Generator", "g0", "p_max_pu")
    monkeypatch.setitem(conftest.SERIES, availability, [1.0, 1.0, math.nan, 1.0])
    connection.execute(
        "UPDATE expression_series SET value = 'NaN' WHERE component_type = ? "
        "AND component_name = ? AND attribute = ? AND timestep_index = 2",
        list(availability),
    )
    named = "Generator[name in ('g0', 'g3')]"
    text = f"sum(where({named}.p_max_pu > 0, sum(1 / {named}.p, over=time), 0))"

    # Act / Assert
    with pytest.raises(DivisionByZeroError):
        BothPaths(source, connection).read_statement(text)


def test_a_division_skips_a_cell_whose_dividend_is_a_gap(
    source: ConformanceSource,
    connection: duckdb.DuckDBPyConnection,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The engine divides only where both sides hold a value. With a gap in the price at
    timestep 2, g0's zero ``p`` there is no cell. At objective weights 4, 1, 2 and 1, g0
    adds 25.5 and g3 56.25 over six, and g2 adds 0 over eight."""
    # Arrange
    north = ("Bus", "north", "marginal_price")
    monkeypatch.setitem(conftest.SERIES, north, [30.0, 45.0, math.nan, 60.0])
    connection.execute(
        "UPDATE expression_series SET value = 'NaN' WHERE component_type = ? "
        "AND component_name = ? AND attribute = ? AND timestep_index = 2",
        list(north),
    )
    text = "mean(where(Generator.marginal_cost > 0, Bus['north'].marginal_price / Generator.p, 0))"

    # Act
    value, is_held = BothPaths(source, connection).read_statement(text)

    # Assert
    assert value == pytest.approx(81.75 / 20)
    assert is_held


_KEYS = {"carrier": CARRIER_BY_GENERATOR, "bus": BUS_BY_GENERATOR}

type KeyGroups = Sequence[Sequence[int]]


def _build_key_codes(plan: AggregatePlan, key: str) -> tuple[list[int], int]:
    """Each component's value of ``key``, numbered in the order the components first hold
    it, as a caller numbers the values of a key it ranks."""
    labels = [_KEYS[key].get(component.name) for component in plan.components]
    index = {label: position for position, label in enumerate(dict.fromkeys(labels))}
    return [index[label] for label in labels], len(index)


def _shift_groups(rows: list[tuple[Any, ...]], offset: int) -> list[tuple[Any, ...]]:
    return [(row[0] + offset, *row[1:]) for row in rows]


_KEY_GROUP_FORMULAS = [
    pytest.param("Generator.p_max_pu", id="folded"),
    pytest.param("Generator.p_max_pu * Generator.marginal_cost", id="folded-static"),
    pytest.param("Generator[carrier = 'wind'].p_max_pu - 0.5", id="a-selection"),
    pytest.param("Generator.p_max_pu * 0 * Generator.p_nom_opt", id="a-static-nan"),
    pytest.param("Generator.p_max_pu * Generator.p", id="not-folded"),
]

_KEY_GROUP_SHAPES = [
    ("sum", "sum"),
    ("sum", "mean"),
    ("mean", "mean"),
    ("mean", "sum"),
    ("max", "mean"),
    ("min", "sum"),
]

_KEY_GROUP_CASES = [
    *(
        pytest.param(
            text.values[0], False, aggregate, over_time, id=f"{text.id}-{aggregate}-{over_time}"
        )
        for text in _KEY_GROUP_FORMULAS
        for aggregate, over_time in _KEY_GROUP_SHAPES
    ),
    *(
        pytest.param("Generator.p_max_pu - 0.6", True, "sum", over_time, id=f"split-{over_time}")
        for over_time in ("sum", "mean")
    ),
]


@pytest.mark.parametrize(("text", "is_split_by_sign", "aggregate", "over_time"), _KEY_GROUP_CASES)
@pytest.mark.parametrize(
    "bucket_starts", [pytest.param(None, id="whole"), pytest.param((0, 2), id="buckets")]
)
def test_each_key_group_answers_what_grouping_by_that_key_alone_answers(
    text: str,
    is_split_by_sign: bool,
    aggregate: str,
    over_time: str,
    bucket_starts: tuple[int, ...] | None,
    source: ConformanceSource,
    connection: duckdb.DuckDBPyConnection,
) -> None:
    """Each component is a group, and each value of carrier and of bus is a key group after
    them. Wind's key group holds g2's series beside g3's static cell, and g3 names no bus."""
    # Arrange
    ungrouped = build_aggregate_plan(parse_derived_value(text), source)
    assert isinstance(ungrouped, AggregatePlan), ungrouped
    codes, count = _build_codes(ungrouped, "component")
    by_carrier, carriers = _build_key_codes(ungrouped, "carrier")
    by_bus, buses = _build_key_codes(ungrouped, "bus")
    key_groups = [
        [count + code for code in by_carrier],
        [count + carriers + code for code in by_bus],
    ]

    def group(by: Sequence[int], groups: int, ranked: KeyGroups = ()) -> AggregatePlan:
        return build_grouped_plan(
            ungrouped,
            aggregate,
            by,
            groups,
            over_time=over_time,
            is_split_by_sign=is_split_by_sign,
            bucket_starts=bucket_starts,
            key_groups=ranked,
        )

    paths = BothPaths(source, connection)
    expected = sorted(
        [
            *paths.read_rows(group(codes, count)),
            *_shift_groups(paths.read_rows(group(by_carrier, carriers)), count),
            *_shift_groups(paths.read_rows(group(by_bus, buses)), count + carriers),
        ]
    )
    plan = group(codes, count, key_groups)

    # Act
    rows = sorted(paths.read_rows(plan))

    # Assert
    assert [row[:2] for row in rows] == [row[:2] for row in expected]
    assert [row[2:] for row in rows] == [pytest.approx(row[2:], nan_ok=True) for row in expected]
