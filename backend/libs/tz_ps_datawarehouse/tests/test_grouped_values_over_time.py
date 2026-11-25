"""The grouped read of a value over time, off one stored document and the parquet it names.

c1 holds a constant 0.5 and c2 an inline series, both gas; c3 holds a parquet series and
c4 states nothing, so holds the default of 1.0, both wind. The energy weighting is 1, 1,
2 and 4 over the four snapshots."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import duckdb
import pytest
from tz_ps_datawarehouse.adapters.outbound import _grouped_values
from tz_ps_datawarehouse.adapters.outbound._grouped_values import read_grouped_values
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import QueriedValueHeldAsCurveError, QueryTooLargeError
from tz_ps_models import (
    GroupedSeries,
    GroupedTime,
    GroupKeyValues,
    GroupLimit,
    QueriedValue,
    QueriedValueKind,
    TimeReducedBy,
    TimeReduction,
    ValueQuery,
    ValueTimeQuery,
)

DOCUMENT: dict[str, Any] = {
    "timesteps": ["t0", "t1", "t2", "t3"],
    "snapshot_weightings": {"generators": [1.0, 1.0, 2.0, 4.0]},
    "components": [
        {"component_type": "Generator", "name": "c1", "carrier": "gas", "p_max_pu": 0.5},
        {"component_type": "Generator", "name": "c2", "carrier": "gas"},
        {"component_type": "Generator", "name": "c3", "carrier": "wind"},
        {"component_type": "Generator", "name": "c4", "carrier": "wind"},
    ],
    "parameters": [
        {
            "component_type": "Generator",
            "component_name": "c2",
            "attribute": "p_max_pu",
            "values": [0.1, 0.2, 0.3, 0.4],
        },
        {
            "component_type": "Generator",
            "component_name": "c3",
            "attribute": "p_max_pu",
            "form": "parquet",
            "length": 4,
        },
    ],
}

P_MAX_PU = QueriedValue(QueriedValueKind.ATTRIBUTE, "p_max_pu")
SUPPLY = QueriedValue(QueriedValueKind.MEASURE, "supply")


@pytest.fixture
def series_file(tmp_path: Path) -> Path:
    path = tmp_path / "series.parquet"
    with duckdb.connect() as connection:
        connection.execute(
            "COPY (SELECT 'Generator' AS component_type, 'c3' AS component_name, "
            "'p_max_pu' AS attribute, range::INTEGER AS timestep_index, "
            "CASE WHEN range % 2 = 0 THEN 1.0 ELSE 0.0 END::DOUBLE AS value FROM range(4)) "
            f"TO '{path.as_posix()}' (FORMAT PARQUET)"
        )
    return path


@pytest.fixture
def run_values(tmp_path: Path) -> Path:
    """c1 supplies 1, 2, 3 and 4 with a second row of 1 at t0, at another bus; c3 supplies
    10 at t0. Each has a total row."""
    return _write_run_values(
        tmp_path,
        [
            ("c1", "north", 0, 1.0),
            ("c1", "south", 0, 1.0),
            ("c1", "north", 1, 2.0),
            ("c1", "north", 2, 3.0),
            ("c1", "north", 3, 4.0),
            ("c1", "north", None, 11.0),
            ("c3", "north", 0, 10.0),
            ("c3", "north", 1, 0.0),
            ("c3", "north", 2, 0.0),
            ("c3", "north", 3, 0.0),
            ("c3", "north", None, 10.0),
        ],
    )


def _write_run_values(tmp_path: Path, rows: list[tuple[str, str, int | None, float]]) -> Path:
    path = tmp_path / "run_values.parquet"
    listed = ", ".join(
        f"('measure', 'supply', 'Generator', '{name}', '{bus}', "
        f"{'NULL' if index is None else index}::INTEGER, '{value}'::DOUBLE)"
        for name, bus, index, value in rows
    )
    with duckdb.connect() as connection:
        connection.execute(
            f"COPY (SELECT * FROM (VALUES {listed}) AS held(kind, name, component_type, "
            "component_name, bus, timestep_index, value)) "
            f"TO '{path.as_posix()}' (FORMAT PARQUET)"
        )
    return path


def _read(tmp_path: Path, series_file: Path, *group_by: str, **settings: Any) -> Any:
    run_values = settings.pop("run_values", None)
    query = ValueQuery(
        "Generator",
        settings.pop("value", P_MAX_PU),
        group_by,
        default=1.0,
        varies_over_time=True,
        time_weighting="generators",
        **settings,
    )
    return read_grouped_values(
        DOCUMENT,
        query,
        DuckdbLimits.build_default(tmp_path),
        series_files=[series_file],
        run_values=run_values,
    )


def _approx(*values: float | None) -> Any:
    return pytest.approx(values)


def test_a_constant_an_inline_series_and_a_parquet_series_are_read_together(
    tmp_path: Path, series_file: Path
) -> None:
    grouped = _read(tmp_path, series_file, "time", "carrier")

    assert grouped.keys == (GroupKeyValues("carrier", ("wind", "gas"), 2, False),)
    assert grouped.time == GroupedTime(0, 4, TimeReducedBy.MEAN, (0, 1, 2, 3))
    assert [series.groups for series in grouped.series] == [(0,), (1,)]
    assert grouped.series[0].values == _approx(2.0, 1.0, 2.0, 1.0)
    assert grouped.series[1].values == _approx(0.6, 0.7, 0.8, 0.9)


def test_buckets_take_the_weighted_mean_of_an_attribute(tmp_path: Path, series_file: Path) -> None:
    grouped = _read(
        tmp_path, series_file, "time", "carrier", time=ValueTimeQuery(bucket_starts=(0, 2))
    )

    assert grouped.time == GroupedTime(0, 4, TimeReducedBy.MEAN, (0, 2))
    assert grouped.series[0].values == _approx(1.5, 8 / 6)
    assert grouped.series[1].values == _approx(0.65, 5.2 / 6)


def test_without_time_the_whole_window_is_one_bucket(tmp_path: Path, series_file: Path) -> None:
    grouped = _read(tmp_path, series_file, "carrier")

    assert grouped.time == GroupedTime(0, 4, TimeReducedBy.MEAN, None)
    assert grouped.series == (GroupedSeries((), _approx(11 / 8, 6.5 / 8)),)


def test_a_window_keeps_its_snapshots_alone(tmp_path: Path, series_file: Path) -> None:
    grouped = _read(
        tmp_path, series_file, "time", "carrier", time=ValueTimeQuery(offset=1, limit=2)
    )

    assert grouped.time == GroupedTime(1, 2, TimeReducedBy.MEAN, (1, 2))
    assert grouped.series[0].values == _approx(1.0, 2.0)
    assert grouped.series[1].values == _approx(0.7, 0.8)


def test_a_window_past_the_last_snapshot_is_cut_to_the_time_axis(
    tmp_path: Path, series_file: Path
) -> None:
    grouped = _read(
        tmp_path, series_file, "time", "carrier", time=ValueTimeQuery(offset=2, limit=10)
    )

    assert grouped.time == GroupedTime(2, 2, TimeReducedBy.MEAN, (2, 3))


def test_m4_keeps_the_first_last_lowest_and_highest_of_each_column(
    tmp_path: Path, series_file: Path
) -> None:
    grouped = _read(
        tmp_path,
        series_file,
        "time",
        "carrier",
        filters={"carrier": frozenset({"gas"})},
        time=ValueTimeQuery(reduce=TimeReduction.M4, max_points=1),
    )

    assert grouped.time == GroupedTime(0, 4, TimeReducedBy.M4, None)
    assert grouped.series == (GroupedSeries((0,), _approx(0.6, 0.9), None, (0, 3)),)


def test_buckets_sum_a_measure_summing_each_component_s_rows_first(
    tmp_path: Path, series_file: Path, run_values: Path
) -> None:
    grouped = _read(
        tmp_path,
        series_file,
        "time",
        "carrier",
        value=SUPPLY,
        run_values=run_values,
        is_weighted=True,
        time=ValueTimeQuery(bucket_starts=(0, 2)),
    )

    assert grouped.time == GroupedTime(0, 4, TimeReducedBy.SUM, (0, 2))
    assert grouped.keys == (GroupKeyValues("carrier", ("gas", "wind"), 2, False),)
    assert grouped.series == (
        GroupedSeries((0,), (4.0, 7.0)),
        GroupedSeries((1,), (10.0, 0.0)),
    )


def test_a_measure_that_does_not_vary_reads_its_total(
    tmp_path: Path, series_file: Path, run_values: Path
) -> None:
    query = ValueQuery("Generator", SUPPLY, ("carrier",))

    grouped = read_grouped_values(
        DOCUMENT, query, DuckdbLimits.build_default(tmp_path), run_values=run_values
    )

    assert grouped.series == (GroupedSeries((), (11.0, 10.0)),)


def test_an_answer_over_the_limit_is_refused_before_the_main_statement(
    tmp_path: Path, series_file: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(_grouped_values, "MAX_ANSWER_NUMBERS", 7)

    def refuse(*arguments: object) -> object:
        raise AssertionError("the main statement ran")

    monkeypatch.setattr(_grouped_values, "_read_combined_rows", refuse)

    with pytest.raises(QueryTooLargeError):
        _read(tmp_path, series_file, "time", "carrier")


@pytest.mark.parametrize(
    ("offset", "at"), [(0, (0, 1, 2)), (1, (1, 2, 3))], ids=["lowest-inside", "highest-inside"]
)
def test_m4_keeps_a_column_s_lowest_and_highest_where_they_fall_inside_it(
    tmp_path: Path, series_file: Path, offset: int, at: tuple[int, ...]
) -> None:
    """Wind is 2, 1, 2 and 1."""
    grouped = _read(
        tmp_path,
        series_file,
        "time",
        "carrier",
        filters={"carrier": frozenset({"wind"})},
        time=ValueTimeQuery(offset=offset, limit=3, reduce=TimeReduction.M4, max_points=1),
    )

    assert grouped.series[0].at == at


def test_a_value_stored_weighted_sums_over_time_whatever_its_kind(
    tmp_path: Path, series_file: Path
) -> None:
    grouped = _read(
        tmp_path,
        series_file,
        "time",
        "carrier",
        is_weighted=True,
        time=ValueTimeQuery(bucket_starts=(0, 2)),
    )

    assert grouped.time == GroupedTime(0, 4, TimeReducedBy.SUM, (0, 2))
    assert grouped.series[1].values == _approx(1.3, 1.7)


def test_m4_counts_no_more_points_than_the_window_holds_toward_the_limit(
    tmp_path: Path, series_file: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two series of four snapshots with their ``at`` are 16 numbers, however many
    columns are asked for."""
    monkeypatch.setattr(_grouped_values, "MAX_ANSWER_NUMBERS", 16)

    grouped = _read(
        tmp_path,
        series_file,
        "time",
        "carrier",
        time=ValueTimeQuery(reduce=TimeReduction.M4, max_points=1000),
    )

    assert len(grouped.series) == 2


def test_a_bus_row_holding_nan_adds_nothing_to_its_component(
    tmp_path: Path, series_file: Path
) -> None:
    run_values = _write_run_values(
        tmp_path, [("c1", "north", 0, float("nan")), ("c1", "south", 0, 7.0)]
    )

    grouped = _read(
        tmp_path,
        series_file,
        "time",
        "carrier",
        value=SUPPLY,
        run_values=run_values,
        is_weighted=True,
        time=ValueTimeQuery(limit=1),
    )

    assert grouped.series == (GroupedSeries((0,), (7.0,)),)


def test_a_window_past_the_largest_snapshot_index_answers_an_empty_window(
    tmp_path: Path, series_file: Path
) -> None:
    grouped = _read(tmp_path, series_file, "time", "carrier", time=ValueTimeQuery(offset=2**63))

    assert grouped.time == GroupedTime(2**63, 0, TimeReducedBy.MEAN, ())
    assert grouped.series == ()


def test_the_limit_counts_only_the_components_that_hold_values(
    tmp_path: Path, series_file: Path, run_values: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Only c1 and c3 hold supply, so two series of two buckets are 4 numbers; c2 and c4
    fall in no group of the answer."""
    monkeypatch.setattr(_grouped_values, "MAX_ANSWER_NUMBERS", 4)

    grouped = _read(
        tmp_path,
        series_file,
        "time",
        "component",
        value=SUPPLY,
        run_values=run_values,
        is_weighted=True,
        limits={"component": GroupLimit(2, other=True)},
        time=ValueTimeQuery(bucket_starts=(0, 2)),
    )

    assert len(grouped.series) == 2


def test_a_snapshot_that_weighs_nothing_adds_nothing_to_its_bucket(tmp_path: Path) -> None:
    document = {
        "timesteps": ["t0", "t1"],
        "snapshot_weightings": {"generators": [0.0, 1.0]},
        "components": [{"component_type": "Generator", "name": "c1"}],
        "parameters": [
            {
                "component_type": "Generator",
                "component_name": "c1",
                "attribute": "p_max_pu",
                "values": ["Infinity", 7.0],
            }
        ],
    }
    query = ValueQuery(
        "Generator",
        P_MAX_PU,
        ("time",),
        varies_over_time=True,
        time_weighting="generators",
        time=ValueTimeQuery(bucket_starts=(0,)),
    )

    grouped = read_grouped_values(document, query, DuckdbLimits.build_default(tmp_path))

    assert grouped.series == (GroupedSeries((), (7.0,)),)


def test_a_curve_a_read_component_holds_is_refused_and_one_filtered_out_is_not(
    tmp_path: Path,
) -> None:
    document = {
        "timesteps": ["t0", "t1"],
        "components": [
            {"component_type": "Generator", "name": "c1", "carrier": "gas", "p_max_pu": 0.5},
            {"component_type": "Generator", "name": "c2", "carrier": "wind"},
        ],
        "parameters": [
            {
                "component_type": "Generator",
                "component_name": "c2",
                "attribute": "p_max_pu",
                "value_kind": "curve",
                "x_values": [0.0, 1.0],
                "values": [7.0, 8.0],
            }
        ],
    }

    def read(**filters: frozenset[str]) -> Any:
        query = ValueQuery("Generator", P_MAX_PU, ("time",), varies_over_time=True, filters=filters)
        return read_grouped_values(document, query, DuckdbLimits.build_default(tmp_path))

    with pytest.raises(QueriedValueHeldAsCurveError):
        read()
    assert read(carrier=frozenset({"gas"})).series == (GroupedSeries((), (0.5, 0.5)),)
