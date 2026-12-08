from __future__ import annotations

from dataclasses import fields, replace
from typing import Any

import numpy as np
from tz_ps_models.expressions import FilterOperator
from tz_ps_models.grouped_values import (
    Aggregate,
    FilterCondition,
    FilterMatch,
    GroupedColumn,
    GroupedSeries,
    GroupedValues,
    GroupKey,
    GroupLimit,
    NumberRow,
    OverTime,
    TimeWindow,
    ValueFilter,
    ValueQuery,
)
from tz_ps_models.query_answers import (
    MAX_STORED_ANSWER_NUMBERS,
    calculate_answer_numbers,
    hash_value_query,
    is_storable_answer,
)
from tz_ps_models.version import VersionId


def test_two_spellings_of_one_query_give_one_digest() -> None:
    first = ValueQuery(expression="Generator.p", group_by=("time", "carrier"))
    second = ValueQuery(group_by=("time", "carrier"), expression="Generator.p")

    assert hash_value_query(first) == hash_value_query(second)


def test_limits_given_in_another_order_give_one_digest() -> None:
    first = ValueQuery(limits={"a": GroupLimit(1, False), "b": GroupLimit(2, True)})
    second = ValueQuery(limits={"b": GroupLimit(2, True), "a": GroupLimit(1, False)})

    assert hash_value_query(first) == hash_value_query(second)


def test_a_page_condition_gives_another_digest() -> None:
    bare = ValueQuery(expression="Generator.p")
    filtered = replace(
        bare,
        page_conditions=(FilterCondition("carrier", FilterOperator.IN, ("gas",)),),
    )

    assert hash_value_query(bare) != hash_value_query(filtered)


def test_another_window_gives_another_digest() -> None:
    first = ValueQuery(expression="Generator.p", time=TimeWindow(0, 168, None))
    second = ValueQuery(expression="Generator.p", time=TimeWindow(168, 168, None))

    assert hash_value_query(first) != hash_value_query(second)


def test_another_group_limit_gives_another_digest() -> None:
    first = ValueQuery(expression="Generator.p", limits={"carrier": GroupLimit(25, False)})
    second = ValueQuery(expression="Generator.p", limits={"carrier": GroupLimit(100, False)})

    assert hash_value_query(first) != hash_value_query(second)


def test_the_digest_is_sixty_four_hex_characters() -> None:
    digest = hash_value_query(ValueQuery(expression="Generator.p"))

    assert len(digest) == 64
    assert set(digest) <= set("0123456789abcdef")


_ANOTHER_VALUE: dict[str, Any] = {
    "expression": "Load.p_set",
    "group_by": ("time", "carrier"),
    "aggregate": Aggregate.MEAN,
    "over_time": OverTime.SUM,
    "time": TimeWindow(0, 168, (0, 24)),
    "limits": {"carrier": GroupLimit(25, True)},
    "split_by_sign": True,
    "filter": ValueFilter("Generator", FilterMatch.ANY, ()),
    "page_conditions": (FilterCondition("carrier", FilterOperator.IN, ("gas",)),),
    "expressions": ("Generator.p", "Load.p_set"),
}

# A field that cannot change the digest goes here, each with the reason.
_FIELDS_WITHOUT_EFFECT: dict[str, str] = {}


def test_changing_any_field_of_a_value_query_gives_another_digest() -> None:
    base = ValueQuery(expression="Generator.p")
    names = {each.name for each in fields(ValueQuery)}

    assert names == set(_ANOTHER_VALUE) | set(_FIELDS_WITHOUT_EFFECT)
    for name in names - set(_FIELDS_WITHOUT_EFFECT):
        changed = replace(base, **{name: _ANOTHER_VALUE[name]})
        assert changed != base, name
        assert hash_value_query(changed) != hash_value_query(base), name


def _build_answer(series_count: int, numbers_each: int, *, negative: bool = False) -> GroupedValues:
    def build_row() -> NumberRow:
        return NumberRow(np.zeros(numbers_each), np.ones(numbers_each, dtype=np.bool_))

    series = tuple(
        GroupedSeries((index,), build_row(), build_row() if negative else None)
        for index in range(series_count)
    )
    return GroupedValues(
        version_id=VersionId("v1"),
        results_run_id=None,
        expression="Generator.p",
        unit=None,
        varies_over_time=True,
        component_types=("Generator",),
        aggregate=Aggregate.SUM,
        time=None,
        keys=(GroupKey("carrier", ("gas",), 1, False),),
        series=series,
    )


def test_an_answer_of_one_number_for_each_group_and_step_is_counted() -> None:
    grouped = _build_answer(series_count=3, numbers_each=168)

    assert calculate_answer_numbers(grouped) == 504


def test_a_negative_series_counts_its_own_numbers() -> None:
    grouped = _build_answer(series_count=1, numbers_each=10, negative=True)

    assert calculate_answer_numbers(grouped) == 20


def test_the_series_of_a_column_are_counted() -> None:
    inner = _build_answer(series_count=2, numbers_each=5)
    column = GroupedColumn("Load.p_set", None, ("Load",), inner.series, None)
    grouped = replace(_build_answer(series_count=1, numbers_each=5), columns=(column,))

    assert calculate_answer_numbers(grouped) == 15


def test_an_answer_past_the_limit_is_not_storable() -> None:
    grouped = _build_answer(series_count=1, numbers_each=MAX_STORED_ANSWER_NUMBERS + 1)

    assert is_storable_answer(grouped) is False


def test_an_answer_at_the_limit_is_storable() -> None:
    grouped = _build_answer(series_count=1, numbers_each=MAX_STORED_ANSWER_NUMBERS)

    assert is_storable_answer(grouped) is True
