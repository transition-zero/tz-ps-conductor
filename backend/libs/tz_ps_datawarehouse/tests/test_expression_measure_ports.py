"""How this adapter reads the rows of a measure.

The declared measures table holds one row per component, measure and timestep, so this
adapter adds those rows up before a statement reads them. The expression engine reads
their sum as well, so a formula that is not a plain sum, such as a ``max``, answers a
different number if they are read apart.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from pathlib import Path

import numpy as np
import numpy.typing as npt
import pytest
from tz_ps_datawarehouse import MisindexedMeasureError
from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_datawarehouse.adapters.outbound.git_document_store._expression_aggregates import (
    read_expression_aggregate,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_expression_sql import AggregatePlan, UnsupportedPart, build_aggregate_plan
from tz_ps_expressions import parse_derived_value
from tz_ps_models import RUN_VALUES_COLUMNS, Framework, Measure
from tz_ps_models.expressions import AttributeFacts, Cells, Quantity, Selection
from tz_ps_pypsa import PyPSAFramework

LINES = ("one", "two")

TIMESTEPS = 2

PORTED = {"one": (2.0, 3.0), "two": (1.0, 1.0)}
"""Each line's two rows of ``revenue`` at every timestep. They add up to 5 and 2, and the
first of each is 2 and 1, so a ``max`` tells the sum from the first row alone."""

_Row = tuple[str, str, str, str, str, int | None, float]
"""One row of ``RUN_VALUES_COLUMNS``, whose timestep is NULL on a total."""

_COLUMN_TYPES = {
    "kind": "VARCHAR",
    "name": "VARCHAR",
    "component_type": "VARCHAR",
    "component_name": "VARCHAR",
    "location": "VARCHAR",
    "timestep_index": "INTEGER",
    "value": "DOUBLE",
}

BUSES = ("north", "south")
"""The bus each port is at, as a framework attributes a branch's value."""

CAPACITIES = {"one": (10.0, 20.0), "two": (5.0, 5.0)}
"""Each line's two rows of ``optimal_capacity``, which is one number over the horizon. They
add up to 30 and 10."""


_FRAMEWORK = PyPSAFramework()


class _Facts:
    @property
    def timestep_count(self) -> int:
        return TIMESTEPS

    @property
    def framework(self) -> Framework:
        return _FRAMEWORK

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        return None

    def has_network(self) -> bool:
        return True

    def list_matches(self, reference: Quantity | Selection) -> list[str]:
        return list(LINES)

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

    def read_measure(self, measure: Measure, selection: Selection | None) -> Cells:
        raise AssertionError("a plan reads a measure from storage, never from here")


def _write_run_values(path: Path, *, ports: int) -> Path:
    """One row per line, port and timestep, beside the total row each one carries, in
    ``RUN_VALUES_COLUMNS``. Each port names the bus it is at, which is what tells one
    component's two rows apart."""
    import duckdb

    rows: list[_Row] = [
        ("measure", "revenue", "Line", name, BUSES[port], step, values[port])
        for name, values in PORTED.items()
        for step in range(TIMESTEPS)
        for port in range(ports)
    ]
    rows.extend(
        ("measure", "revenue", "Line", name, BUSES[port], None, values[port] * TIMESTEPS)
        for name, values in PORTED.items()
        for port in range(ports)
    )
    rows.extend(
        ("measure", "optimal_capacity", "Line", name, BUSES[port], None, values[port])
        for name, values in CAPACITIES.items()
        for port in range(ports)
    )
    held = path / "run_values.parquet"
    with duckdb.connect() as connection:
        declared = ", ".join(f"{column} {_COLUMN_TYPES[column]}" for column in RUN_VALUES_COLUMNS)
        connection.execute(f"CREATE TABLE held ({declared})")
        connection.executemany("INSERT INTO held VALUES (?, ?, ?, ?, ?, ?, ?)", rows)
        connection.execute(f"COPY held TO '{held.as_posix()}' (FORMAT parquet)")
    return held


def _write_irregular_run_values(path: Path) -> Path:
    """A writer that carries one line's second port at one timestep alone, and leaves it
    out of the totals. Neither shipped writer does this, and a reader that looked only at
    the totals and the first timestep would read the two rows apart."""
    import duckdb

    rows: list[_Row] = [
        ("measure", "revenue", "Line", name, BUSES[0], step, PORTED[name][0])
        for name in PORTED
        for step in range(TIMESTEPS)
    ]
    rows.append(("measure", "revenue", "Line", "one", BUSES[1], 1, 7.0))
    rows.extend(
        ("measure", "revenue", "Line", name, BUSES[0], None, PORTED[name][0] * TIMESTEPS)
        for name in PORTED
    )
    held = path / "run_values.parquet"
    with duckdb.connect() as connection:
        declared = ", ".join(f"{column} {_COLUMN_TYPES[column]}" for column in RUN_VALUES_COLUMNS)
        connection.execute(f"CREATE TABLE held ({declared})")
        connection.executemany("INSERT INTO held VALUES (?, ?, ?, ?, ?, ?, ?)", rows)
        connection.execute(f"COPY held TO '{held.as_posix()}' (FORMAT parquet)")
    return held


def _write_run_values_holding(path: Path, value: float | None, step: int) -> Path:
    """Line one's revenue, with ``value`` at ``step`` and 2.0 at every other timestep. A
    None leaves that timestep out of the file."""
    import duckdb

    rows: list[_Row] = [
        ("measure", "revenue", "Line", "one", BUSES[0], held, 2.0)
        for held in range(TIMESTEPS)
        if held != step
    ]
    if value is not None:
        rows.append(("measure", "revenue", "Line", "one", BUSES[0], step, value))
    rows.append(("measure", "revenue", "Line", "one", BUSES[0], None, 2.0 * TIMESTEPS))
    held = path / "run_values.parquet"
    with duckdb.connect() as connection:
        declared = ", ".join(f"{column} {_COLUMN_TYPES[column]}" for column in RUN_VALUES_COLUMNS)
        connection.execute(f"CREATE TABLE held ({declared})")
        connection.executemany("INSERT INTO held VALUES (?, ?, ?, ?, ?, ?, ?)", rows)
        connection.execute(f"COPY held TO '{held.as_posix()}' (FORMAT parquet)")
    return held


def _read_file(text: str, root: Path, run_values: Path) -> tuple[float | None, bool]:
    limits = DuckdbLimits(256 * 1024 * 1024, root / "tmp")
    answer = read_expression_aggregate(
        _build_plan(text), {}, StoredSeries(root / "series", limits), run_values, limits
    )
    return answer.value, answer.is_held


def _write_rows(path: Path, rows: list[_Row]) -> Path:
    import duckdb

    held = path / "run_values.parquet"
    with duckdb.connect() as connection:
        declared = ", ".join(f"{column} {_COLUMN_TYPES[column]}" for column in RUN_VALUES_COLUMNS)
        connection.execute(f"CREATE TABLE held ({declared})")
        connection.executemany("INSERT INTO held VALUES (?, ?, ?, ?, ?, ?, ?)", rows)
        connection.execute(f"COPY held TO '{held.as_posix()}' (FORMAT parquet)")
    return held


def _build_plan(text: str) -> AggregatePlan:
    plan = build_aggregate_plan(parse_derived_value(text), _Facts())
    assert not isinstance(plan, UnsupportedPart), plan.reason
    return plan


def _read(text: str, root: Path, *, ports: int) -> tuple[float | None, bool]:
    limits = DuckdbLimits(256 * 1024 * 1024, root / "tmp")
    answer = read_expression_aggregate(
        _build_plan(text),
        {},
        StoredSeries(root / "series", limits),
        _write_run_values(root, ports=ports),
        limits,
    )
    return answer.value, answer.is_held


def test_a_component_holding_two_port_rows_reads_their_sum(tmp_path: Path) -> None:
    """The lines hold 5 and 2 at every timestep once their rows are added, so the largest
    cell is 5. Read apart, the largest row would be 3."""
    value, is_held = _read("max(revenue(Line))", tmp_path, ports=2)

    assert is_held
    assert value == pytest.approx(5.0)


def test_the_port_rows_of_a_file_whose_location_column_is_named_bus_are_added(
    tmp_path: Path,
) -> None:
    # Arrange
    import duckdb

    newer = _write_run_values(tmp_path, ports=2)
    older = tmp_path / "older.parquet"
    with duckdb.connect() as connection:
        connection.execute(
            f"COPY (SELECT * RENAME (location AS bus) FROM '{newer.as_posix()}') "
            f"TO '{older.as_posix()}' (FORMAT parquet)"
        )
    limits = DuckdbLimits(256 * 1024 * 1024, tmp_path / "tmp")

    # Act
    answer = read_expression_aggregate(
        _build_plan("max(revenue(Line))"),
        {},
        StoredSeries(tmp_path / "series", limits),
        older,
        limits,
    )

    # Assert
    assert answer.value == pytest.approx(5.0)


def test_a_component_holding_one_row_reads_that_row(tmp_path: Path) -> None:
    """With one row each the adapter adds nothing up, so the largest cell is 2."""
    value, is_held = _read("max(revenue(Line))", tmp_path, ports=1)

    assert is_held
    assert value == pytest.approx(2.0)


def test_a_sum_answers_the_same_number_either_way(tmp_path: Path) -> None:
    """A sum of every cell cannot tell the two apart, which is why the ``max`` above is the
    test that holds this rule."""
    value, is_held = _read("sum(revenue(Line))", tmp_path, ports=2)

    assert is_held
    assert value == pytest.approx(14.0)


def test_a_second_row_at_one_timestep_alone_still_reads_their_sum(tmp_path: Path) -> None:
    """Line one holds 2 at every timestep and 7 more at the second, so the largest cell is
    9. Read apart, the largest row would be 7."""
    limits = DuckdbLimits(256 * 1024 * 1024, tmp_path / "tmp")

    answer = read_expression_aggregate(
        _build_plan("max(revenue(Line))"),
        {},
        StoredSeries(tmp_path / "series", limits),
        _write_irregular_run_values(tmp_path),
        limits,
    )

    assert answer.is_held
    assert answer.value == pytest.approx(9.0)


def test_a_formula_naming_one_measure_twice_reads_each_row_once(tmp_path: Path) -> None:
    """Two leaves of one measure name the same rows. The keys they are read by must hold
    each row once, or the join answers every row of that measure twice."""
    value, is_held = _read("sum(where(revenue(Line) > 0, revenue(Line)))", tmp_path, ports=2)

    assert is_held
    assert value == pytest.approx(14.0)


def test_a_formula_naming_one_unported_measure_twice_is_not_refused(tmp_path: Path) -> None:
    """With one row per component a repeated key looks like a repeated timestep, so the
    read is refused where it should answer."""
    value, is_held = _read("max(revenue(Line) * 0 + revenue(Line))", tmp_path, ports=1)

    assert is_held
    assert value == pytest.approx(2.0)


def test_a_repeated_timestep_is_refused_for_an_unported_component_beside_a_ported_one(
    tmp_path: Path,
) -> None:
    """One component's two buses do not add up another component's two rows of one bus.
    Line one holds a row at each of two buses, which the adapter adds up as the engine
    does. Line two holds two rows of one bus at one timestep, which neither reads as one
    cell, so the read is refused."""
    rows: list[_Row] = [
        ("measure", "revenue", "Line", "one", BUSES[port], step, 2.0)
        for step in range(TIMESTEPS)
        for port in range(2)
    ]
    rows.extend(
        ("measure", "revenue", "Line", "two", BUSES[0], step, 1.0) for step in range(TIMESTEPS)
    )
    rows.append(("measure", "revenue", "Line", "two", BUSES[0], 0, 7.0))

    with pytest.raises(MisindexedMeasureError, match="more than one row"):
        _read_file("sum(revenue(Line))", tmp_path, _write_rows(tmp_path, rows))


def test_an_unported_component_beside_a_ported_one_reads_its_own_row(tmp_path: Path) -> None:
    """Line one holds 2.0 at each of two buses, which add to 4.0 at each timestep. Line two
    holds one row of 1.0, which is its own cell, so the largest cell is 4.0."""
    rows: list[_Row] = [
        ("measure", "revenue", "Line", "one", BUSES[port], step, 2.0)
        for step in range(TIMESTEPS)
        for port in range(2)
    ]
    rows.extend(
        ("measure", "revenue", "Line", "two", BUSES[0], step, 1.0) for step in range(TIMESTEPS)
    )

    value, is_held = _read_file("max(revenue(Line))", tmp_path, _write_rows(tmp_path, rows))

    assert is_held
    assert value == pytest.approx(4.0)


def test_two_totals_of_a_measure_that_varies_over_time_are_not_read(tmp_path: Path) -> None:
    """A measure that varies over time is read from its rows over time, and the total is
    the number the writer also kept. Neither path reads that total, so two of them answer
    the same number as one and the read is not refused."""
    rows: list[_Row] = [
        ("measure", "revenue", "Line", "one", BUSES[0], step, 2.0) for step in range(TIMESTEPS)
    ]
    rows.extend(
        ("measure", "revenue", "Line", "one", BUSES[0], None, value) for value in (4.0, 9.0)
    )

    value, is_held = _read_file("sum(revenue(Line))", tmp_path, _write_rows(tmp_path, rows))

    assert is_held
    assert value == pytest.approx(2.0 * TIMESTEPS)


def test_a_measure_value_that_is_not_a_number_is_a_gap(tmp_path: Path) -> None:
    """A row holding no number is left out, as a series value holding none is, so a total
    adds the hours it has. The reader the engine uses marks the same cell a gap, which
    ``tests/test_measure_gaps.py`` holds."""
    run_values = _write_run_values_holding(tmp_path, math.nan, 1)

    value, is_held = _read_file("sum(revenue(Line))", tmp_path, run_values)

    assert is_held
    assert value == pytest.approx(2.0 * (TIMESTEPS - 1))


def test_a_measure_with_a_timestep_left_out_adds_the_rows_it_holds(tmp_path: Path) -> None:
    """A row that is absent and a row holding no number come to the same total, because the
    engine's reader leaves both out."""
    run_values = _write_run_values_holding(tmp_path, None, 1)

    value, is_held = _read_file("sum(revenue(Line))", tmp_path, run_values)

    assert is_held
    assert value == pytest.approx(2.0 * (TIMESTEPS - 1))


def test_a_port_row_holding_no_number_makes_the_whole_cell_a_gap(tmp_path: Path) -> None:
    """The engine adds a component's port rows up before it reads any of them, so a NaN at
    one port makes that cell a gap, not the other port's number. Line one holds 2.0 at
    north and a NaN at south in the second timestep, so only its first timestep counts."""
    rows: list[_Row] = [
        ("measure", "revenue", "Line", "one", BUSES[port], step, value)
        for step in range(TIMESTEPS)
        for port, value in enumerate((2.0, 3.0) if step == 0 else (2.0, math.nan))
    ]
    held = _write_rows(tmp_path, rows)

    for text in ("sum(revenue(Line))", "max(revenue(Line))"):
        value, is_held = _read_file(text, tmp_path, held)
        assert is_held, text
        assert value == pytest.approx(5.0), text


def test_a_component_holding_a_total_and_no_rows_over_time_is_refused(tmp_path: Path) -> None:
    """The engine repeats that total at every timestep and one aggregate reads no cell for
    it, so the read is refused rather than answering a different number."""
    rows: list[_Row] = [
        ("measure", "revenue", "Line", "one", BUSES[0], step, 2.0) for step in range(TIMESTEPS)
    ]
    rows.append(("measure", "revenue", "Line", "two", BUSES[0], None, 8.0))

    with pytest.raises(MisindexedMeasureError, match="none of its rows over time"):
        _read_file("sum(revenue(Line))", tmp_path, _write_rows(tmp_path, rows))


def test_a_component_holding_two_rows_of_one_timestep_is_refused(tmp_path: Path) -> None:
    """Two rows of one component, bus and timestep make more rows than the horizon has
    timesteps, which this read counts without holding a group for every cell."""
    rows: list[_Row] = [
        ("measure", "revenue", "Line", "one", BUSES[0], step, 2.0) for step in range(TIMESTEPS)
    ]
    rows.append(("measure", "revenue", "Line", "one", BUSES[0], 1, 7.0))

    with pytest.raises(MisindexedMeasureError, match="more than one row"):
        _read_file("sum(revenue(Line))", tmp_path, _write_rows(tmp_path, rows))


def test_a_repeated_timestep_is_answered_where_the_ports_are_added_up(tmp_path: Path) -> None:
    """Adding a component's port rows up adds a repeated row of one bus the same way the
    engine does, so there is nothing to refuse. Line one holds 2.0 and 3.0 at its two
    buses, and 7.0 again at the first, which is 12.0 in the first timestep."""
    rows: list[_Row] = [
        ("measure", "revenue", "Line", "one", BUSES[port], step, value)
        for step in range(TIMESTEPS)
        for port, value in enumerate((2.0, 3.0))
    ]
    rows.append(("measure", "revenue", "Line", "one", BUSES[0], 0, 7.0))

    value, is_held = _read_file("max(revenue(Line))", tmp_path, _write_rows(tmp_path, rows))

    assert is_held
    assert value == pytest.approx(12.0)


def test_a_repeated_timestep_beside_a_missing_one_is_refused(tmp_path: Path) -> None:
    """The rows still number the horizon, so counting them finds nothing. Each group counts
    its own timesteps in a bitstring instead, where two rows of one timestep light one
    bit."""
    rows: list[_Row] = [
        ("measure", "revenue", "Line", "one", BUSES[0], step, 2.0)
        for step in range(TIMESTEPS)
        if step != 0
    ]
    rows.append(("measure", "revenue", "Line", "one", BUSES[0], 1, 7.0))

    with pytest.raises(MisindexedMeasureError, match="more than one row"):
        _read_file("max(revenue(Line))", tmp_path, _write_rows(tmp_path, rows))


def test_two_totals_of_a_measure_that_is_one_number_are_refused(tmp_path: Path) -> None:
    """``optimal_capacity`` is one number over the horizon, so the total row is the cell.
    Two of them are two cells here and one number there, so the read is refused."""
    rows: list[_Row] = [
        ("measure", "optimal_capacity", "Line", "one", BUSES[0], None, 4.0) for _ in range(2)
    ]

    with pytest.raises(MisindexedMeasureError, match="more than one row"):
        _read_file("sum(optimal_capacity(Line))", tmp_path, _write_rows(tmp_path, rows))


def test_a_row_past_the_horizon_reaches_no_cell(tmp_path: Path) -> None:
    """The engine joins the axis of the horizon, so a row naming a timestep beyond it
    reaches no cell. The check must not count one either, and must not hand it to a
    bitstring that covers the horizon alone."""
    rows: list[_Row] = [
        ("measure", "revenue", "Line", "one", BUSES[0], step, 2.0) for step in range(TIMESTEPS)
    ]
    rows.append(("measure", "revenue", "Line", "one", BUSES[0], TIMESTEPS + 7, 99.0))

    value, is_held = _read_file("sum(revenue(Line))", tmp_path, _write_rows(tmp_path, rows))

    assert is_held
    assert value == pytest.approx(2.0 * TIMESTEPS)


def test_a_component_holding_only_a_row_past_the_horizon_is_not_a_total_alone(
    tmp_path: Path,
) -> None:
    """The engine pads such a group with gaps, so it is not a group holding a total
    alone."""
    rows: list[_Row] = [
        ("measure", "revenue", "Line", "one", BUSES[0], step, 2.0) for step in range(TIMESTEPS)
    ]
    rows.append(("measure", "revenue", "Line", "two", BUSES[0], TIMESTEPS + 1, 5.0))
    rows.append(("measure", "revenue", "Line", "two", BUSES[0], None, 5.0))

    value, is_held = _read_file("sum(revenue(Line))", tmp_path, _write_rows(tmp_path, rows))

    assert is_held
    assert value == pytest.approx(2.0 * TIMESTEPS)


def test_a_measure_the_formula_leaves_out_is_not_read(tmp_path: Path) -> None:
    """The check reads one measure's rows for the components that measure's own leaf
    selects. A measure no leaf names can hold rows of any shape, as the two totals of
    ``optimal_capacity`` do here, because no cell of the answer reads them."""
    rows: list[_Row] = [
        ("measure", "revenue", "Line", name, BUSES[0], step, 2.0)
        for name in LINES
        for step in range(TIMESTEPS)
    ]
    rows.extend(
        ("measure", "optimal_capacity", "Line", "one", BUSES[0], None, value)
        for value in (4.0, 5.0)
    )

    value, is_held = _read_file("sum(revenue(Line))", tmp_path, _write_rows(tmp_path, rows))

    assert is_held
    assert value == pytest.approx(2.0 * len(LINES) * TIMESTEPS)


def test_a_component_the_formula_leaves_out_is_not_read(tmp_path: Path) -> None:
    """A measure's selection names the components a formula reads. One it leaves out can
    hold rows of any shape, because no cell of the answer reads them."""
    rows: list[_Row] = [
        ("measure", "revenue", "Line", "one", BUSES[0], step, 2.0) for step in range(TIMESTEPS)
    ]
    rows.append(("measure", "revenue", "Line", "three", BUSES[0], None, 99.0))

    value, is_held = _read_file("sum(revenue(Line))", tmp_path, _write_rows(tmp_path, rows))

    assert is_held
    assert value == pytest.approx(2.0 * TIMESTEPS)


def test_a_total_of_a_ported_measure_reads_the_sum_of_its_rows(tmp_path: Path) -> None:
    """``optimal_capacity`` is one number over the horizon, and its rows carry a port as
    well, so the largest is 30 and not 20."""
    value, is_held = _read("max(optimal_capacity(Line))", tmp_path, ports=2)

    assert is_held
    assert value == pytest.approx(30.0)
