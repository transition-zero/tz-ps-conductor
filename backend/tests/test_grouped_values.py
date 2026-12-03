from __future__ import annotations

from collections.abc import Sequence

import numpy as np
import pytest
from tz_ps_models import (
    Aggregate,
    GroupedSeries,
    GroupKey,
    GroupLimit,
    OverTime,
    ReducedTime,
    TimeWindow,
    ValueQuery,
)
from tz_ps_models.expressions import Cells, Weighting

from tz_ps_conductor import grouped_values
from tz_ps_conductor.errors import InvalidValueQueryError, QueryTooLargeError
from tz_ps_conductor.grouped_values import (
    PreCombined,
    build_grouped_values,
    validate_value_query,
)

_NAMES = ("a", "b", "c")


def _build_cells(
    values: Sequence[Sequence[float]],
    held: Sequence[Sequence[bool]] | None = None,
    *,
    hours: int = 0,
    weights: Sequence[float] | None = None,
) -> Cells:
    grid = np.asarray(values, dtype=np.float64)
    width = grid.shape[1]
    return Cells(
        grid,
        np.ones(grid.shape, dtype=np.bool_) if held is None else np.asarray(held),
        _NAMES[: grid.shape[0]],
        ("Generator",) * grid.shape[0],
        has_time=True,
        hours=hours,
        weighting=Weighting("generators", np.asarray(weights or [1.0] * width)),
    )


def test_a_cell_no_row_holds_is_left_out_of_the_sum_and_the_mean() -> None:
    # Arrange
    cells = _build_cells([[1.0, 2.0], [3.0, 99.0]], [[True, True], [True, False]])
    query = ValueQuery("x", group_by=("time",), aggregate=Aggregate.MEAN)

    # Act
    grouped = build_grouped_values(cells, {}, query)

    # Assert
    assert grouped.series == (GroupedSeries((), (2.0, 2.0)),)


def test_a_position_no_row_holds_answers_null() -> None:
    # Arrange
    cells = _build_cells([[1.0, 2.0]], [[True, False]])

    # Act
    grouped = build_grouped_values(cells, {}, ValueQuery("x", group_by=("time",)))

    # Assert
    assert grouped.series == (GroupedSeries((), (1.0, None)),)


def test_a_row_holding_no_value_of_a_key_groups_under_null() -> None:
    # Arrange
    cells = _build_cells([[1.0], [2.0], [4.0]])
    carriers = {"carrier": ("gas", None, "gas")}

    # Act
    grouped = build_grouped_values(cells, carriers, ValueQuery("x", group_by=("carrier",)))

    # Assert
    assert grouped.keys == (GroupKey("carrier", ("gas", None), 2, has_other=False),)
    assert grouped.series == (GroupedSeries((), (5.0, 2.0)),)


def test_the_groups_past_the_limit_combine_into_one_more_by_the_aggregate() -> None:
    # Arrange
    cells = _build_cells([[1.0, 1.0], [-5.0, 0.0], [2.0, 4.0]])
    query = ValueQuery(
        "x",
        group_by=("time", "component"),
        aggregate=Aggregate.MAX,
        limits={"component": GroupLimit(1, other=True)},
    )

    # Act
    grouped = build_grouped_values(cells, {"component": _NAMES}, query)

    # Assert
    assert grouped.keys == (GroupKey("component", ("c",), 3, has_other=True),)
    assert grouped.series == (
        GroupedSeries((0,), (2.0, 4.0)),
        GroupedSeries((1,), (1.0, 1.0)),
    )


def test_the_groups_past_the_limit_are_left_out_without_other() -> None:
    # Arrange
    cells = _build_cells([[1.0], [-5.0], [2.0]])
    query = ValueQuery(
        "x", group_by=("component",), limits={"component": GroupLimit(2, other=False)}
    )

    # Act
    grouped = build_grouped_values(cells, {"component": _NAMES}, query)

    # Assert
    assert grouped.keys == (GroupKey("component", ("b", "c"), 3, has_other=False),)
    assert grouped.series == (GroupedSeries((), (-5.0, 2.0)),)


def test_split_by_sign_sums_each_sign_inside_a_time_step_before_time_reduces() -> None:
    # Arrange
    cells = _build_cells([[4.0, -1.0], [-3.0, 2.0]], hours=1)
    query = ValueQuery("x", split_by_sign=True)

    # Act
    grouped = build_grouped_values(cells, {}, query)

    # Assert
    assert grouped.series == (GroupedSeries((), (6.0,), (-4.0,)),)


def test_a_window_that_ends_mid_bucket_reduces_only_the_window() -> None:
    # Arrange
    cells = _build_cells([[1.0, 2.0, 4.0, 8.0, 16.0, 32.0]], weights=[1.0, 1.0, 3.0, 1.0, 2.0, 1.0])
    query = ValueQuery(
        "x",
        group_by=("time",),
        over_time=OverTime.MEAN,
        time=TimeWindow(offset=1, limit=4, bucket_starts=(1, 3)),
    )

    # Act
    grouped = build_grouped_values(cells, {}, query)

    # Assert
    assert grouped.time == ReducedTime(1, 4, OverTime.MEAN, (1, 3))
    assert grouped.series == (GroupedSeries((), ((2.0 + 12.0) / 4.0, (8.0 + 32.0) / 3.0)),)


def test_a_sum_of_a_power_over_the_window_multiplies_by_the_weighting() -> None:
    # Arrange
    cells = _build_cells([[1.0, 2.0], [3.0, 4.0]], weights=[2.0, 5.0])

    # Act
    grouped = build_grouped_values(cells, {}, ValueQuery("x", over_time=OverTime.SUM))

    # Assert
    assert grouped.time == ReducedTime(0, 2, OverTime.SUM, None)
    assert grouped.series == (GroupedSeries((), (4.0 * 2.0 + 6.0 * 5.0,)),)


def test_a_power_reduces_by_its_mean_when_the_query_names_no_reduction() -> None:
    # Arrange
    cells = _build_cells([[1.0, 3.0]], weights=[1.0, 3.0])

    # Act
    grouped = build_grouped_values(cells, {}, ValueQuery("x"))

    # Assert
    assert grouped.time is not None
    assert grouped.time.reduced_by is OverTime.MEAN
    assert grouped.series == (GroupedSeries((), (2.5,)),)


def test_an_answer_of_more_numbers_than_the_limit_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_ANSWER_NUMBERS", 3)
    cells = _build_cells([[1.0, 2.0], [3.0, 4.0]])
    query = ValueQuery("x", group_by=("time", "component"))

    # Act / Assert
    with pytest.raises(QueryTooLargeError):
        build_grouped_values(cells, {"component": _NAMES[:2]}, query)


@pytest.mark.parametrize(
    ("aggregate", "values", "carriers"),
    [
        pytest.param(Aggregate.MAX, [[6.0], [6.0], [10.0]], ("a", "a", "b"), id="max"),
        pytest.param(Aggregate.MEAN, [[1.0]] * 5 + [[4.0]], ("a",) * 5 + ("b",), id="mean"),
    ],
)
def test_groups_rank_by_their_combined_values_not_by_their_rows(
    aggregate: Aggregate, values: list[list[float]], carriers: tuple[str, ...]
) -> None:
    # Arrange
    cells = Cells(
        np.asarray(values),
        np.ones((len(values), 1), dtype=np.bool_),
        tuple(f"g{row}" for row in range(len(values))),
        ("Generator",) * len(values),
        has_time=True,
        hours=0,
        weighting=Weighting("generators", np.ones(1)),
    )
    query = ValueQuery(
        "x",
        group_by=("carrier",),
        aggregate=aggregate,
        limits={"carrier": GroupLimit(1)},
    )

    # Act
    grouped = build_grouped_values(cells, {"carrier": carriers}, query)

    # Assert
    assert grouped.keys == (GroupKey("carrier", ("b",), 2, has_other=False),)


def test_a_mean_over_time_of_a_value_neither_a_power_nor_an_energy_is_answered() -> None:
    # Arrange
    cells = _build_cells([[1.0, 3.0]], hours=2)

    # Act
    grouped = build_grouped_values(cells, {}, ValueQuery("x", over_time=OverTime.MEAN))

    # Assert
    assert grouped.series == (GroupedSeries((), (2.0,)),)


def test_a_sum_over_time_of_a_value_neither_a_power_nor_an_energy_is_refused() -> None:
    # Arrange
    cells = _build_cells([[1.0, 3.0]], hours=2)

    # Act / Assert
    with pytest.raises(InvalidValueQueryError) as refused:
        build_grouped_values(cells, {}, ValueQuery("x", over_time=OverTime.SUM))
    assert refused.value.field == "over_time"


def test_an_answer_of_no_values_is_held_to_the_limit_too(monkeypatch: pytest.MonkeyPatch) -> None:
    # Arrange
    monkeypatch.setattr(grouped_values, "MAX_ANSWER_NUMBERS", 3)
    nothing = Cells(
        np.zeros((0, 4)),
        np.zeros((0, 4), dtype=np.bool_),
        (),
        (),
        has_time=True,
        hours=0,
        weighting=Weighting("generators", np.ones(4)),
    )

    # Act / Assert
    with pytest.raises(QueryTooLargeError):
        build_grouped_values(nothing, {}, ValueQuery("x", group_by=("time",)))


def test_a_negative_window_offset_is_refused() -> None:
    # Arrange
    cells = _build_cells([[1.0, 2.0, 3.0]])

    # Act / Assert
    with pytest.raises(InvalidValueQueryError) as refused:
        build_grouped_values(cells, {}, ValueQuery("x", time=TimeWindow(offset=-1)))
    assert refused.value.field == "time.offset"


@pytest.mark.parametrize(
    ("window", "field"),
    [
        pytest.param(TimeWindow(bucket_starts=()), "time.bucket_starts", id="no-buckets"),
        pytest.param(TimeWindow(limit=0), "time.limit", id="empty-window"),
        pytest.param(TimeWindow(limit=-1), "time.limit", id="negative-limit"),
    ],
)
def test_a_window_the_schema_would_refuse_is_refused_to_a_python_caller(
    window: TimeWindow, field: str
) -> None:
    # Act / Assert
    with pytest.raises(InvalidValueQueryError) as refused:
        validate_value_query(ValueQuery("x", group_by=("time",), time=window))
    assert refused.value.field == field


def _build_pre_combined(
    counts: Sequence[Sequence[float]], negative: Sequence[Sequence[float]] | None = None
) -> PreCombined:
    return PreCombined(
        np.asarray(counts, dtype=np.float64),
        None if negative is None else np.asarray(negative, dtype=np.float64),
    )


def test_a_mean_of_rows_storage_combined_divides_by_their_cells_not_by_their_rows() -> None:
    """Storage answers one row per group, each the sum of its components. Two such rows
    fold into the mean of every component they hold, and not into the mean of two means:
    four cells worth 12 and one worth 3 average 3, where the two sums average 7.5."""
    # Arrange
    cells = _build_cells([[12.0], [3.0]])
    query = ValueQuery("x", group_by=("carrier",), aggregate=Aggregate.MEAN)
    carriers = {"carrier": ("wind", "wind")}

    # Act
    grouped = build_grouped_values(cells, carriers, query, _build_pre_combined([[4.0], [1.0]]))

    # Assert
    assert grouped.series == (GroupedSeries((), (3.0,)),)


def test_a_sign_split_of_rows_storage_combined_adds_the_parts_it_answered() -> None:
    """Each row carries its whole figure and the part of it below zero, so folding two
    rows adds each part: 10 and -4 make 6 above zero and -4 below."""
    # Arrange
    cells = _build_cells([[6.0], [-1.0]])
    query = ValueQuery("x", group_by=("carrier",), split_by_sign=True)
    carriers = {"carrier": ("wind", "wind")}

    # Act
    grouped = build_grouped_values(
        cells, carriers, query, _build_pre_combined([[2.0], [2.0]], [[-4.0], [-3.0]])
    )

    # Assert
    assert grouped.series == (GroupedSeries((), (12.0,), (-7.0,)),)
