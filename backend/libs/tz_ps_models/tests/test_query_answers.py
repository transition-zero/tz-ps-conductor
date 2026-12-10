from __future__ import annotations

import json
import math
from dataclasses import fields, replace
from datetime import UTC, datetime
from typing import Any

import numpy as np
import pytest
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
    ReducedTime,
    TimeWindow,
    ValueFilter,
    ValueQuery,
)
from tz_ps_models.network import NetworkKey, NetworkRecord
from tz_ps_models.query_answers import (
    ANSWER_FORMAT,
    MAX_STORED_ANSWER_NUMBERS,
    build_answer_key,
    calculate_answer_numbers,
    hash_value_query,
    is_readable_stored_answer,
    is_storable_answer,
    parse_stored_grouped_values,
    serialize_grouped_values_for_storage,
)
from tz_ps_models.types import NetworkStatus
from tz_ps_models.version import VersionId, VersionInfo


def _build_record(
    *,
    created_at: datetime = datetime(2026, 1, 1, tzinfo=UTC),
    status: NetworkStatus = NetworkStatus.NOT_RUN,
) -> NetworkRecord:
    return NetworkRecord(
        key=NetworkKey(project="acme", name="baseline"),
        framework_name="pypsa",
        created_at=created_at,
        metadata={},
        version=VersionInfo(
            version_id=VersionId("1"),
            version_number=1,
            title="v1",
            created_at=created_at,
            status=status,
        ),
    )


_NO_RUN_VALUES = ""
"""What ``read_run_values_revision`` answers for a version that holds no run values."""

_RUN_VALUES = "measures/run-1"
_MOVED_RUN_VALUES = "measures/run-2"


def test_a_network_created_again_under_one_name_gives_another_answer_key() -> None:
    query = ValueQuery(expression="Generator.p")
    before = _build_record(created_at=datetime(2026, 1, 1, tzinfo=UTC))
    again = _build_record(created_at=datetime(2026, 2, 2, tzinfo=UTC))

    assert build_answer_key(before, query, _NO_RUN_VALUES) != build_answer_key(
        again, query, _NO_RUN_VALUES
    )


def test_a_version_that_holds_results_now_gives_another_answer_key() -> None:
    query = ValueQuery(expression="Generator.p")
    before = _build_record(status=NetworkStatus.NOT_RUN)
    solved = _build_record(status=NetworkStatus.SUCCEEDED)

    assert build_answer_key(before, query, _NO_RUN_VALUES) != build_answer_key(
        solved, query, _NO_RUN_VALUES
    )


def test_a_version_whose_run_values_moved_gives_another_answer_key() -> None:
    """A measures write moves the run values of one version and keeps its id, so the
    revision is the only part of the key that parts the values before that write from the
    values after it."""
    query = ValueQuery(expression="Generator.p")
    record = _build_record()

    assert build_answer_key(record, query, _RUN_VALUES) != build_answer_key(
        record, query, _MOVED_RUN_VALUES
    )


def test_two_queries_on_one_version_give_two_answer_keys() -> None:
    record = _build_record()

    assert build_answer_key(
        record, ValueQuery(expression="Generator.p"), _NO_RUN_VALUES
    ) != build_answer_key(record, ValueQuery(expression="Load.p"), _NO_RUN_VALUES)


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


def _build_answer(
    series_count: int,
    numbers_each: int,
    *,
    negative: bool = False,
    gaps: bool = False,
    columns: int = 0,
    over_time: bool = False,
    numbers: list[float] | None = None,
) -> GroupedValues:
    def build_row() -> NumberRow:
        held = np.ones(numbers_each, dtype=np.bool_)
        if gaps:
            held[::2] = False
        row = np.array(numbers if numbers is not None else np.arange(numbers_each) + 0.5)
        return NumberRow(row, held)

    series = tuple(
        GroupedSeries((index,), build_row(), build_row() if negative else None)
        for index in range(series_count)
    )
    time = ReducedTime(0, numbers_each, OverTime.MEAN, (0, 24)) if over_time else None
    built_columns = tuple(
        GroupedColumn(f"Load.p_set{index}", "MW", ("Load",), series, time)
        for index in range(columns)
    )
    return GroupedValues(
        version_id=VersionId("v1"),
        results_run_id=None,
        expression="Generator.p",
        unit=None,
        varies_over_time=True,
        component_types=("Generator",),
        aggregate=Aggregate.SUM,
        time=time,
        keys=(GroupKey("carrier", ("gas",), 1, False),),
        series=series,
        columns=built_columns,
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


@pytest.mark.parametrize(
    "grouped",
    [
        pytest.param(_build_answer(series_count=2, numbers_each=3), id="two-series"),
        pytest.param(_build_answer(series_count=1, numbers_each=3, negative=True), id="negative"),
        pytest.param(_build_answer(series_count=1, numbers_each=3, gaps=True), id="gaps"),
        pytest.param(_build_answer(series_count=1, numbers_each=3, columns=2), id="two-columns"),
        pytest.param(_build_answer(series_count=1, numbers_each=3, over_time=True), id="over-time"),
    ],
)
def test_a_stored_answer_reads_back_as_the_answer_it_was(grouped: GroupedValues) -> None:
    read = parse_stored_grouped_values(serialize_grouped_values_for_storage(grouped))

    assert read == grouped


def test_a_non_finite_number_reads_back_as_itself() -> None:
    grouped = _build_answer(series_count=1, numbers_each=3, numbers=[math.inf, -math.inf, math.nan])

    held = serialize_grouped_values_for_storage(grouped)
    read = parse_stored_grouped_values(held)

    assert read is not None
    assert list(read.series[0].values[:2]) == [math.inf, -math.inf]
    assert math.isnan(read.series[0].values[2] or 0.0) is True
    assert json.loads(held, parse_constant=_refuse_constant)


def _refuse_constant(name: str) -> None:
    raise AssertionError(f"the stored text holds the bare token {name}")


_EDGE_NUMBERS = [
    math.nan,
    math.inf,
    -math.inf,
    0.0,
    0.1 + 0.2,
    1.2345678901234567e-308,
    -4.9406564584124654e-324,
    1.7976931348623157e308,
]
"""A row that reaches every path of the stored form: the three non-finite spellings, a gap,
a number no decimal form holds exactly, and the widest float64 numpy writes."""


def test_a_row_of_edge_numbers_reads_back_as_the_same_float64() -> None:
    held = np.ones(len(_EDGE_NUMBERS), dtype=np.bool_)
    held[3] = False
    row = NumberRow(np.array(_EDGE_NUMBERS, dtype=np.float64), held)
    grouped = replace(
        _build_answer(series_count=1, numbers_each=1),
        series=(GroupedSeries((0,), row, None),),
    )

    read = parse_stored_grouped_values(serialize_grouped_values_for_storage(grouped))

    assert read is not None
    numbers = list(read.series[0].values)
    assert numbers[0] is not None and math.isnan(numbers[0])
    assert numbers[1:4] == [math.inf, -math.inf, None]
    assert numbers[4:] == _EDGE_NUMBERS[4:]


def test_an_answer_stored_under_another_format_reads_as_nothing() -> None:
    held = json.loads(serialize_grouped_values_for_storage(_build_answer(1, 1)))
    held["format"] = ANSWER_FORMAT + 1

    assert parse_stored_grouped_values(json.dumps(held)) is None


def test_text_this_codec_did_not_write_reads_as_nothing() -> None:
    assert parse_stored_grouped_values("{}") is None
    assert parse_stored_grouped_values("not json") is None


def _stored_document() -> dict[str, Any]:
    stored: dict[str, Any] = json.loads(serialize_grouped_values_for_storage(_build_fixed_answer()))
    return stored


def test_a_document_without_an_answer_reads_as_nothing() -> None:
    held = {"format": ANSWER_FORMAT}

    assert parse_stored_grouped_values(json.dumps(held)) is None


def test_a_number_spelled_another_way_reads_as_nothing() -> None:
    held = _stored_document()
    held["answer"]["series"][0]["negative"][0] = "inf"

    assert parse_stored_grouped_values(json.dumps(held)) is None


@pytest.mark.parametrize("answer", [5, "text", [], None])
def test_an_answer_that_is_not_an_object_reads_as_nothing(answer: object) -> None:
    held = {"format": ANSWER_FORMAT, "answer": answer}

    assert parse_stored_grouped_values(json.dumps(held)) is None


@pytest.mark.parametrize("marker", [True, 1.0, "1"])
def test_a_format_marker_that_is_not_the_integer_reads_as_nothing(marker: object) -> None:
    held = _stored_document()
    held["format"] = marker

    assert parse_stored_grouped_values(json.dumps(held)) is None


def test_text_nested_too_deeply_to_read_reads_as_nothing() -> None:
    assert parse_stored_grouped_values("[" * 100_000) is None


def _build_fixed_answer() -> GroupedValues:
    time = ReducedTime(0, 2, OverTime.SUM, (0, 24))
    column_time = ReducedTime(2, 4, OverTime.MEAN, None)
    series = GroupedSeries((0,), (1.5, None), (-math.inf, 2.0))
    column_series = GroupedSeries((1, 2), (3.5, math.nan), None)
    return GroupedValues(
        version_id=VersionId("v1"),
        results_run_id="run-1",
        expression="Generator.p",
        unit="MW",
        varies_over_time=True,
        component_types=("Generator",),
        aggregate=Aggregate.MAX,
        time=time,
        keys=(GroupKey("carrier", ("gas", None), 2, True),),
        series=(series,),
        ignored_page_keys=("bus",),
        columns=(GroupedColumn("Load.p_set", None, ("Load",), (column_series,), column_time),),
    )


_EXPECTED_SERIES = {"groups": [0], "values": [1.5, None], "negative": ["-Infinity", 2.0]}
_EXPECTED_TIME = {"offset": 0, "limit": 2, "reduced_by": "sum", "starts": [0, 24]}
_EXPECTED_COLUMN_SERIES = {"groups": [1, 2], "values": [3.5, "NaN"], "negative": None}
_EXPECTED_COLUMN_TIME = {"offset": 2, "limit": 4, "reduced_by": "mean", "starts": None}
_EXPECTED_STORED = {
    "format": 1,
    "answer": {
        "version_id": "v1",
        "results_run_id": "run-1",
        "expression": "Generator.p",
        "unit": "MW",
        "varies_over_time": True,
        "component_types": ["Generator"],
        "aggregate": "max",
        "time": _EXPECTED_TIME,
        "keys": [{"by": "carrier", "values": ["gas", None], "total": 2, "has_other": True}],
        "series": [_EXPECTED_SERIES],
        "ignored_page_keys": ["bus"],
        "columns": [
            {
                "expression": "Load.p_set",
                "unit": None,
                "component_types": ["Load"],
                "series": [_EXPECTED_COLUMN_SERIES],
                "time": _EXPECTED_COLUMN_TIME,
            }
        ],
    },
}


def test_the_stored_shape_is_the_one_answer_format_names() -> None:
    """Fails when the stored shape moves without ANSWER_FORMAT moving. Read the docstring
    of ANSWER_FORMAT before changing the expected text."""
    grouped = _build_fixed_answer()

    assert json.loads(serialize_grouped_values_for_storage(grouped)) == _EXPECTED_STORED
    assert _EXPECTED_STORED["format"] == ANSWER_FORMAT


def test_a_text_of_an_earlier_format_is_not_readable() -> None:
    """A caller that counts the answers a version holds asks this, so a text the codec
    cannot read reads as no answer at all."""
    held = serialize_grouped_values_for_storage(_build_fixed_answer())

    assert is_readable_stored_answer(held) is True
    assert is_readable_stored_answer(held.replace('"format":1', '"format":0')) is False
    assert is_readable_stored_answer("") is False
