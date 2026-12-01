"""A measure one component holds once for each bus it connects.

The declared measures table holds one row per component, measure and timestep, so this
adapter adds those rows up before a statement reads them. The expression engine reads
their sum as well, so a formula that is not a plain sum, such as a ``max``, answers a
different number if they are read apart.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

import numpy as np
import numpy.typing as npt
import pytest
from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_datawarehouse.adapters.outbound.git_document_store._expression_aggregates import (
    read_expression_aggregate,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_expression_sql import AggregatePlan, UnsupportedPart, build_aggregate_plan
from tz_ps_expressions import Measure, parse_derived_value
from tz_ps_models.expressions import AttributeFacts, Cells, Quantity, Selection

LINES = ("one", "two")

TIMESTEPS = 2

PORTED = {"one": (2.0, 3.0), "two": (1.0, 1.0)}
"""Each line's two rows of ``revenue`` at every timestep. They add up to 5 and 2, and the
first of each is 2 and 1, so a ``max`` tells the sum from the first row alone."""

CAPACITIES = {"one": (10.0, 20.0), "two": (5.0, 5.0)}
"""Each line's two rows of ``optimal_capacity``, which is one number over the horizon. They
add up to 30 and 10."""


class _Facts:
    @property
    def timestep_count(self) -> int:
        return TIMESTEPS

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
    """One row per line, port and timestep, beside the total row each one carries."""
    import duckdb

    rows: list[tuple[str, str, str, int | None, str, float]] = [
        ("Line", name, "revenue", step, "measure", values[port])
        for name, values in PORTED.items()
        for step in range(TIMESTEPS)
        for port in range(ports)
    ]
    rows.extend(
        ("Line", name, "revenue", None, "measure", values[port] * TIMESTEPS)
        for name, values in PORTED.items()
        for port in range(ports)
    )
    rows.extend(
        ("Line", name, "optimal_capacity", None, "measure", values[port])
        for name, values in CAPACITIES.items()
        for port in range(ports)
    )
    held = path / "run_values.parquet"
    with duckdb.connect() as connection:
        connection.execute(
            "CREATE TABLE held (component_type VARCHAR, component_name VARCHAR, "
            "name VARCHAR, timestep_index INTEGER, kind VARCHAR, value DOUBLE)"
        )
        connection.executemany("INSERT INTO held VALUES (?, ?, ?, ?, ?, ?)", rows)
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


def test_a_total_of_a_ported_measure_reads_the_sum_of_its_rows(tmp_path: Path) -> None:
    """``optimal_capacity`` is one number over the horizon, and its rows carry a port as
    well, so the largest is 30 and not 20."""
    value, is_held = _read("max(optimal_capacity(Line))", tmp_path, ports=2)

    assert is_held
    assert value == pytest.approx(30.0)
