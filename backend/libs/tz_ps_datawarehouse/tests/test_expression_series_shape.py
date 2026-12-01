"""A stored series whose rows do not number the series is refused, not read.

``read_series_arrays`` puts each value at the place its index names, so it refuses a
repeated or an absent index (`backend/CLAUDE.md`). One aggregate reads the same rows
without placing them, so a repeated row would be added twice and the formula would answer
a number nobody can get to. The two paths must refuse the same file.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

import numpy as np
import numpy.typing as npt
import pytest
from tz_ps_datawarehouse.adapters.outbound._series_arrays import MisindexedSeriesError
from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_datawarehouse.adapters.outbound.git_document_store._expression_aggregates import (
    read_expression_aggregate,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_expression_sql import AggregatePlan, UnsupportedPart, build_aggregate_plan
from tz_ps_expressions import Measure, parse_derived_value
from tz_ps_models.expressions import AttributeFacts, AttributeKind, Cells, Quantity, Selection

GENERATORS = ("g0", "g1")

TIMESTEPS = 2

_Row = tuple[str, str, str, int | None, float]
"""One row of a stored series: component type, component name, attribute, timestep, value."""


class _Facts:
    @property
    def timestep_count(self) -> int:
        return TIMESTEPS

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

    def read_measure(self, measure: Measure, selection: Selection | None) -> Cells:
        raise AssertionError("this document holds no measure")


def _build_document() -> dict[str, object]:
    """Every generator's ``p_max_pu`` held apart, which is what names the partition."""
    return {
        "parameters": [
            {
                "component_type": "Generator",
                "component_name": name,
                "attribute": "p_max_pu",
                "form": "series",
                "length": TIMESTEPS,
            }
            for name in GENERATORS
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


def _build_plan(text: str) -> AggregatePlan:
    plan = build_aggregate_plan(parse_derived_value(text), _Facts())
    assert not isinstance(plan, UnsupportedPart), plan.reason
    return plan


def _read(text: str, root: Path, rows: Sequence[_Row]) -> tuple[float | None, bool]:
    _write_series(root, rows)
    limits = DuckdbLimits(256 * 1024 * 1024, root / "tmp")
    answer = read_expression_aggregate(
        _build_plan(text), _build_document(), StoredSeries(root / "series", limits), None, limits
    )
    return answer.value, answer.is_held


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


def test_a_series_whose_rows_skip_a_timestep_is_refused(tmp_path: Path) -> None:
    """Index 0 and 2 over two rows name a timestep the series has not got."""
    with pytest.raises(MisindexedSeriesError, match="p_max_pu"):
        _read(
            "sum(Generator.p_max_pu)",
            tmp_path,
            _build_rows(g0=[(0, 1.0), (2, 2.0)], g1=[(0, 3.0), (1, 4.0)]),
        )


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
