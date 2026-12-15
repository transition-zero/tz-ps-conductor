"""A stored series that holds one timestep twice is refused, not read.

A read of the values puts each at the place its index names, so one of the two wins; one
aggregate reads both as cells and adds them. Neither answer is the other's, so the read is
refused, which is what `read_series_arrays` does with such a series. The
engine's own read of a value query keeps no such rule: it copies the rows into a handover
and places them (`read_staged_series`), so it answers a number for this file.

Every other shape is read as that read reads it. A timestep no row names is a gap, and so
is a row the document declares and the parquet does not hold; a row past the horizon
reaches no cell either way.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

import numpy as np
import numpy.typing as npt
import pytest
from tz_ps_datawarehouse.adapters.outbound._series_arrays import MisindexedSeriesError
from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _expression_aggregates
from tz_ps_datawarehouse.adapters.outbound.git_document_store._expression_aggregates import (
    VersionFiles,
    read_expression_aggregate,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._series_aggregates import (
    write_proven_aggregates,
    write_stored_aggregates,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_expression_sql import AggregatePlan, UnsupportedPart, build_aggregate_plan
from tz_ps_expressions import parse_derived_value
from tz_ps_models import Framework, Measure
from tz_ps_models.expressions import AttributeFacts, AttributeKind, Cells, Quantity, Selection
from tz_ps_pypsa import PyPSAFramework

GENERATORS = ("g0", "g1")

TIMESTEPS = 2

_Row = tuple[str, str, str, int | None, float]
"""One row of a stored series: component type, component name, attribute, timestep, value."""


_FRAMEWORK = PyPSAFramework()


class _Facts:
    first_timestep = 0

    @property
    def timestep_count(self) -> int:
        return TIMESTEPS

    @property
    def framework(self) -> Framework:
        return _FRAMEWORK

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        if (component_type, attribute) == ("Generator", "p_max_pu"):
            return AttributeFacts(AttributeKind.INPUT, True)
        return None

    def has_network(self) -> bool:
        return True

    def list_matches(self, reference: Quantity | Selection) -> list[str]:
        named = next((held for held in reference.filters if held.key == "name"), None)
        if named is None:
            return list(GENERATORS)
        return [name for name in GENERATORS if name in named.values]

    @property
    def objective(self) -> float | None:
        return None

    @property
    def energy_weighting_name(self) -> str | None:
        return None

    def build_snapshot_weighting(self, name: str | None) -> npt.NDArray[np.float64]:
        return np.ones(TIMESTEPS)

    def read_values(
        self,
        component_type: str,
        attribute: str,
        names: Sequence[str | None],
        is_over_time: bool,
    ) -> tuple[npt.NDArray[np.float64], npt.NDArray[np.bool_]]:
        width = TIMESTEPS if is_over_time else 1
        return (
            np.zeros((len(names), width)),
            np.zeros((len(names), width), dtype=np.bool_),
        )

    def read_references(
        self, component_type: str, attribute: str, names: Sequence[str]
    ) -> list[str | None]:
        return [None for _ in names]

    def list_measure_components(self, measure: Measure) -> list[tuple[str, str]]:
        raise AssertionError("this document holds no measure")

    def read_measure(self, measure: Measure, selection: Selection | None) -> Cells:
        raise AssertionError("this document holds no measure")


def _build_document(named: Sequence[str] = GENERATORS) -> dict[str, object]:
    """Each named generator's ``p_max_pu`` held apart, which is what names the partition
    and what says how many values the series holds."""
    return {
        "parameters": [
            {
                "component_type": "Generator",
                "component_name": name,
                "attribute": "p_max_pu",
                "form": "parquet",
                "length": TIMESTEPS,
            }
            for name in named
        ]
    }


def _write_series(root: Path, rows: Sequence[_Row]) -> Path:
    """The rows in the partitions the writer makes: one folder for the component type and
    one for the attribute."""
    import duckdb

    location = root / "series"
    with duckdb.connect() as connection:
        connection.execute(
            "CREATE TABLE held (component_type VARCHAR, component_name VARCHAR, "
            "attribute VARCHAR, timestep_index INTEGER, value DOUBLE)"
        )
        connection.executemany("INSERT INTO held VALUES (?, ?, ?, ?, ?)", list(rows))
        connection.execute(
            f"COPY held TO '{location.as_posix()}' "
            "(FORMAT PARQUET, PARTITION_BY (component_type, attribute))"
        )
    return location


def _build_longer_document() -> dict[str, object]:
    """g0's series holds one value more than the horizon, which the model reports as a
    value problem and no read refuses."""
    return {
        "parameters": [
            {
                "component_type": "Generator",
                "component_name": "g0",
                "attribute": "p_max_pu",
                "form": "parquet",
                "length": TIMESTEPS + 1,
            }
        ]
    }


def _build_plan(text: str) -> AggregatePlan:
    plan = build_aggregate_plan(parse_derived_value(text), _Facts())
    assert not isinstance(plan, UnsupportedPart), plan.reason
    return plan


def _read(text: str, root: Path, rows: Sequence[_Row]) -> tuple[float | None, bool]:
    return _read_with_document(text, root, rows, _build_document())


def _read_with_document(
    text: str, root: Path, rows: Sequence[_Row], document: dict[str, object]
) -> tuple[float | None, bool]:
    _write_series(root, rows)
    limits = DuckdbLimits(256 * 1024 * 1024, root / "tmp")
    answer = read_expression_aggregate(
        _build_plan(text),
        document,
        VersionFiles(StoredSeries(root / "series", limits), None, None),
        limits,
    )
    cell = answer.cells.read_one()
    return cell.value, cell.is_held


def _build_rows(**held: Sequence[tuple[int | None, float]]) -> list[_Row]:
    return [
        ("Generator", name, "p_max_pu", step, value)
        for name, values in held.items()
        for step, value in values
    ]


def test_a_series_whose_rows_number_it_is_read(tmp_path: Path) -> None:
    value, is_held = _read(
        "sum(Generator.p_max_pu)",
        tmp_path,
        _build_rows(g0=[(0, 1.0), (1, 2.0)], g1=[(0, 3.0), (1, 4.0)]),
    )

    assert is_held
    assert value == pytest.approx(10.0)


def test_a_series_holding_one_timestep_twice_is_refused(tmp_path: Path) -> None:
    """Two rows of index 0 would be added as two cells, and the engine's read refuses the
    same file."""
    with pytest.raises(MisindexedSeriesError, match="p_max_pu"):
        _read(
            "sum(Generator.p_max_pu)",
            tmp_path,
            _build_rows(g0=[(0, 1.0), (0, 2.0)], g1=[(0, 3.0), (1, 4.0)]),
        )


def test_a_series_whose_rows_skip_a_timestep_reads_that_timestep_as_a_gap(
    tmp_path: Path,
) -> None:
    """Index 0 and 2 over a horizon of two: the second row reaches no cell, and the
    timestep no row names is a gap, so g0 answers one cell."""
    value, is_held = _read(
        "sum(Generator.p_max_pu)",
        tmp_path,
        _build_rows(g0=[(0, 1.0), (2, 2.0)], g1=[(0, 3.0), (1, 4.0)]),
    )

    assert is_held
    assert value == pytest.approx(8.0)


def test_a_series_holding_fewer_rows_than_the_document_says_reads_the_rest_as_gaps(
    tmp_path: Path,
) -> None:
    """The document says each series holds two values and g0's rows hold one. The engine's
    read puts that one value in an array of the horizon's length and leaves the rest
    NaN."""
    value, is_held = _read(
        "sum(Generator.p_max_pu)", tmp_path, _build_rows(g0=[(0, 1.0)], g1=[(0, 3.0), (1, 4.0)])
    )

    assert is_held
    assert value == pytest.approx(8.0)


def test_a_series_the_document_declares_and_the_parquet_holds_none_of_falls_back(
    tmp_path: Path,
) -> None:
    """A component with no stored series takes its one number, or the framework's default,
    on both paths. Here the facts answer no value at all, so g0 holds no cell."""
    value, is_held = _read(
        "sum(Generator.p_max_pu)", tmp_path, _build_rows(g1=[(0, 3.0), (1, 4.0)])
    )

    assert is_held
    assert value == pytest.approx(7.0)


def test_a_series_row_past_the_horizon_is_left_out_as_the_engine_leaves_it_out(
    tmp_path: Path,
) -> None:
    """The engine puts each value at its index in an array of the horizon's length and
    drops a row past the end (``read_staged_series``). A version whose series is longer
    than its timesteps loads with a value problem, so this file reaches a read."""
    value, is_held = _read_with_document(
        "sum(Generator[name in ('g0')].p_max_pu)",
        tmp_path,
        _build_rows(g0=[(0, 1.0), (1, 2.0), (2, 99.0)]),
        _build_longer_document(),
    )

    assert is_held
    assert value == pytest.approx(3.0)


def test_a_series_of_a_component_the_formula_leaves_out_is_not_checked(tmp_path: Path) -> None:
    """The formula reads g0 alone, so g1's rows reach no cell of the answer and their shape
    cannot refuse the read, as a measure's rows cannot."""
    value, is_held = _read(
        "sum(Generator[name in ('g0')].p_max_pu)",
        tmp_path,
        _build_rows(g0=[(0, 1.0), (1, 2.0)], g1=[(0, 3.0), (0, 4.0)]),
    )

    assert is_held
    assert value == pytest.approx(3.0)


_THREE_TIMESTEPS = 3


class _ThreeTimestepFacts(_Facts):
    """A horizon long enough to hold a gap between two rows that both sit inside it."""

    first_timestep = 0

    @property
    def timestep_count(self) -> int:
        return _THREE_TIMESTEPS

    def build_snapshot_weighting(self, name: str | None) -> npt.NDArray[np.float64]:
        return np.ones(_THREE_TIMESTEPS)


def _read_over_three_timesteps(
    text: str, root: Path, rows: Sequence[_Row]
) -> tuple[float | None, bool]:
    _write_series(root, rows)
    limits = DuckdbLimits(256 * 1024 * 1024, root / "tmp")
    plan = build_aggregate_plan(parse_derived_value(text), _ThreeTimestepFacts())
    assert not isinstance(plan, UnsupportedPart), plan.reason
    document = {
        "parameters": [
            {
                "component_type": "Generator",
                "component_name": name,
                "attribute": "p_max_pu",
                "form": "parquet",
                "length": _THREE_TIMESTEPS,
            }
            for name in GENERATORS
        ]
    }
    answer = read_expression_aggregate(
        plan, document, VersionFiles(StoredSeries(root / "series", limits), None, None), limits
    )
    cell = answer.cells.read_one()
    return cell.value, cell.is_held


def test_a_series_missing_its_first_timestep_reads_that_timestep_as_a_gap(
    tmp_path: Path,
) -> None:
    """g0 holds index 1 alone. The engine's read of a value query puts that row at index 1
    and leaves index 0 a gap, so this read answers the same number rather than refusing."""
    value, is_held = _read(
        "sum(Generator.p_max_pu)",
        tmp_path,
        _build_rows(g0=[(1, 2.0)], g1=[(0, 3.0), (1, 4.0)]),
    )

    assert is_held
    assert value == pytest.approx(9.0)


def test_a_series_skipping_an_interior_timestep_reads_that_timestep_as_a_gap(
    tmp_path: Path,
) -> None:
    """g0 holds index 0 and 2 of a horizon of three, so index 1 is a gap inside the
    horizon. The engine's read answers the rows it holds, so this read does too."""
    value, is_held = _read_over_three_timesteps(
        "sum(Generator.p_max_pu)",
        tmp_path,
        _build_rows(g0=[(0, 1.0), (2, 2.0)], g1=[(0, 3.0), (1, 4.0), (2, 5.0)]),
    )

    assert is_held
    assert value == pytest.approx(15.0)


_REPEATED_LENGTH = 4
"""g0's rows hold indexes 0, 1, 1 and 3: the least index is 0 and the largest is the count
less one, so the stored aggregates keep a row for it."""


def _build_repeated_rows() -> list[_Row]:
    return _build_rows(
        g0=[(0, 1.0), (1, 2.0), (1, 3.0), (3, 4.0)],
        g1=[(0, 3.0), (1, 4.0), (2, 5.0), (3, 6.0)],
    )


def _build_document_of_length(length: int) -> dict[str, object]:
    return {
        "parameters": [
            {
                "component_type": "Generator",
                "component_name": name,
                "attribute": "p_max_pu",
                "form": "parquet",
                "length": length,
            }
            for name in GENERATORS
        ]
    }


def _read_with_aggregates(
    root: Path, document: dict[str, object], aggregates: Path | None
) -> tuple[float | None, bool]:
    limits = DuckdbLimits(256 * 1024 * 1024, root / "tmp")
    answer = read_expression_aggregate(
        _build_plan("sum(Generator.p_max_pu)"),
        document,
        VersionFiles(StoredSeries(root / "series", limits), None, aggregates),
        limits,
    )
    cell = answer.cells.read_one()
    return cell.value, cell.is_held


def _write_saved_aggregates(root: Path) -> Path:
    """The file a save writes beside the partitions."""
    limits = DuckdbLimits(256 * 1024 * 1024, root / "tmp")
    destination = root / "series-aggregates.parquet"
    assert write_stored_aggregates(StoredSeries(root / "series", limits), destination, limits)
    return destination


def _write_aggregates_by_hand(root: Path, rows: Sequence[tuple[object, ...]], columns: str) -> Path:
    import duckdb

    destination = root / "series-aggregates.parquet"
    with duckdb.connect() as connection:
        connection.execute(f"CREATE TABLE held ({columns})")
        placeholders = ", ".join("?" * len(rows[0]))
        connection.executemany(f"INSERT INTO held VALUES ({placeholders})", list(rows))
        connection.execute(f"COPY held TO '{destination.as_posix()}' (FORMAT PARQUET)")
    return destination


_EARLIER_COLUMNS = (
    "component_type VARCHAR, component_name VARCHAR, attribute VARCHAR, mean DOUBLE, "
    "min DOUBLE, max DOUBLE, length BIGINT"
)
"""The stored aggregates as a release before the distinct count wrote them."""

_COLUMNS = f"{_EARLIER_COLUMNS}, distinct_timesteps BIGINT"


@pytest.fixture()
def shape_checks(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """One entry for each time the read checks series rows for a repeated timestep."""
    checked: list[int] = []
    real = _expression_aggregates._validate_no_repeated_timestep

    def _count(found: Sequence[Sequence[object]]) -> None:
        checked.append(len(found))
        real(found)

    monkeypatch.setattr(_expression_aggregates, "_validate_no_repeated_timestep", _count)
    return checked


def test_a_saved_aggregates_row_of_a_repeated_series_proves_nothing(
    tmp_path: Path, shape_checks: list[int]
) -> None:
    """The save keeps a row for 0, 1, 1, 3, and its distinct count says three, not four."""
    _write_series(tmp_path, _build_repeated_rows())
    aggregates = _write_saved_aggregates(tmp_path)

    with pytest.raises(MisindexedSeriesError, match="g0"):
        _read_with_aggregates(tmp_path, _build_document_of_length(_REPEATED_LENGTH), aggregates)

    assert shape_checks == [1]


def test_a_version_with_no_aggregates_file_still_refuses_a_repeated_series(
    tmp_path: Path,
) -> None:
    _write_series(tmp_path, _build_repeated_rows())

    with pytest.raises(MisindexedSeriesError, match="g0"):
        _read_with_aggregates(
            tmp_path,
            _build_document_of_length(_REPEATED_LENGTH),
            tmp_path / "series-aggregates.parquet",
        )


def test_an_aggregates_file_without_the_distinct_count_still_refuses_a_repeated_series(
    tmp_path: Path,
) -> None:
    _write_series(tmp_path, _build_repeated_rows())
    aggregates = _write_aggregates_by_hand(
        tmp_path,
        [("Generator", name, "p_max_pu", 1.0, 1.0, 1.0, _REPEATED_LENGTH) for name in GENERATORS],
        _EARLIER_COLUMNS,
    )

    with pytest.raises(MisindexedSeriesError, match="g0"):
        _read_with_aggregates(tmp_path, _build_document_of_length(_REPEATED_LENGTH), aggregates)


def test_an_aggregates_row_whose_length_is_not_the_documents_proves_nothing(
    tmp_path: Path,
) -> None:
    """The row says g0 holds two indexes once each; the document says four, and the
    partitions hold 0, 1, 1, 3."""
    _write_series(tmp_path, _build_repeated_rows())
    aggregates = _write_aggregates_by_hand(
        tmp_path,
        [
            ("Generator", name, "p_max_pu", 1.0, 1.0, 1.0, TIMESTEPS, TIMESTEPS)
            for name in GENERATORS
        ],
        _COLUMNS,
    )

    with pytest.raises(MisindexedSeriesError, match="g0"):
        _read_with_aggregates(tmp_path, _build_document_of_length(_REPEATED_LENGTH), aggregates)


def _write_earlier_aggregates(root: Path) -> Path:
    return _write_aggregates_by_hand(
        root,
        [("Generator", name, "p_max_pu", 1.0, 1.0, 1.0, TIMESTEPS) for name in GENERATORS],
        _EARLIER_COLUMNS,
    )


def test_an_earlier_releases_aggregates_file_written_again_proves_every_series(
    tmp_path: Path, shape_checks: list[int]
) -> None:
    _write_series(tmp_path, _build_rows(g0=[(0, 1.0), (1, 2.0)], g1=[(0, 3.0), (1, 4.0)]))
    aggregates = _write_earlier_aggregates(tmp_path)
    limits = DuckdbLimits(256 * 1024 * 1024, tmp_path / "tmp")
    _read_with_aggregates(tmp_path, _build_document(), aggregates)
    assert shape_checks == [len(GENERATORS)]

    write_proven_aggregates(StoredSeries(tmp_path / "series", limits), aggregates, limits)
    value, is_held = _read_with_aggregates(tmp_path, _build_document(), aggregates)

    assert is_held
    assert value == pytest.approx(10.0)
    assert shape_checks == [len(GENERATORS)]


def test_an_aggregates_file_with_the_distinct_count_is_not_written_again(
    tmp_path: Path,
) -> None:
    _write_series(tmp_path, _build_rows(g0=[(0, 1.0), (1, 2.0)], g1=[(0, 3.0), (1, 4.0)]))
    aggregates = _write_saved_aggregates(tmp_path)
    limits = DuckdbLimits(256 * 1024 * 1024, tmp_path / "tmp")
    before = aggregates.stat()

    write_proven_aggregates(StoredSeries(tmp_path / "series", limits), aggregates, limits)

    after = aggregates.stat()
    assert (after.st_ino, after.st_mtime_ns) == (before.st_ino, before.st_mtime_ns)
