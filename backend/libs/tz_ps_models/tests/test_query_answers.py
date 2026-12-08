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


_FULL_QUERY = ValueQuery(
    expression="Generator.p",
    group_by=("time", "carrier"),
    aggregate=Aggregate.SUM,
    over_time=OverTime.MEAN,
    time=TimeWindow(0, 168, (0, 24)),
    limits={"carrier": GroupLimit(25, True)},
    split_by_sign=True,
    filter=ValueFilter(
        "Generator",
        FilterMatch.ANY,
        (FilterCondition("bus.country", FilterOperator.EQUAL, ("GB",)),),
    ),
    page_conditions=(FilterCondition("carrier", FilterOperator.IN, ("gas", "coal")),),
    expressions=("Generator.p", "Load.p_set"),
)

_ANOTHER_FIELD_VALUE: dict[type, dict[str, Any]] = {
    ValueQuery: {
        "expression": "Load.p_set",
        "group_by": ("time",),
        "aggregate": Aggregate.MAX,
        "over_time": OverTime.SUM,
        "time": TimeWindow(24, 48, None),
        "limits": {},
        "split_by_sign": False,
        "filter": None,
        "page_conditions": (),
        "expressions": ("Load.p_set", "Generator.p"),
    },
    TimeWindow: {"offset": 24, "limit": 336, "bucket_starts": (0, 48)},
    GroupLimit: {"count": 50, "other": False},
    FilterCondition: {
        "key": "fuel",
        "operator": FilterOperator.NOT_IN,
        "values": ("oil",),
    },
    ValueFilter: {"component_type": "Load", "match": FilterMatch.ALL, "conditions": ()},
}

# A field that cannot change the digest is named here with the reason. An entry needs a reason.
_FIELDS_WITHOUT_EFFECT: dict[tuple[type, str], str] = {}

_QUERY_PARTS = tuple(_ANOTHER_FIELD_VALUE)


def _change_field(owner: type, name: str) -> ValueQuery:
    another = _ANOTHER_FIELD_VALUE[owner][name]
    full = _FULL_QUERY
    assert full.filter is not None
    match owner.__name__:
        case "ValueQuery":
            return replace(full, **{name: another})
        case "TimeWindow":
            return replace(full, time=replace(full.time, **{name: another}))
        case "GroupLimit":
            limit = replace(full.limits["carrier"], **{name: another})
            return replace(full, limits={"carrier": limit})
        case "FilterCondition":
            condition = replace(full.page_conditions[0], **{name: another})
            return replace(full, page_conditions=(condition,))
        case _:
            return replace(full, filter=replace(full.filter, **{name: another}))


def test_changing_any_field_of_a_value_query_or_its_parts_gives_another_digest() -> None:
    existing = {(part, each.name) for part in _QUERY_PARTS for each in fields(part)}
    covered = {(part, name) for part, changes in _ANOTHER_FIELD_VALUE.items() for name in changes}

    assert existing == covered | set(_FIELDS_WITHOUT_EFFECT)
    assert all(_FIELDS_WITHOUT_EFFECT.values())
    for part, name in covered - set(_FIELDS_WITHOUT_EFFECT):
        changed = _change_field(part, name)
        assert changed != _FULL_QUERY, (part, name)
        assert hash_value_query(changed) != hash_value_query(_FULL_QUERY), (part, name)


def test_a_full_value_query_keeps_the_digest_that_stored_answers_are_named_by() -> None:
    # A change to the canonical form makes every stored answer unreachable.
    assert (
        hash_value_query(_FULL_QUERY)
        == "8adb20b5702261ed562ef5fe743944473b9d0070e39113473c3b90e3e4ecd31a"
    )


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
