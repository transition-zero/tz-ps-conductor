"""What this adapter binds of a version's inline series.

A version keeps every series of every component shorter than the inline limit in its
document, and a formula names a few of them. The table the statement reads must hold those
few and no others: the rest cost a Python object for each value, outside the memory limit
the DuckDB connection is given.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

import numpy as np
import numpy.typing as npt
from tz_ps_datawarehouse.adapters.outbound._series_codec import _open_connection
from tz_ps_datawarehouse.adapters.outbound.git_document_store._expression_aggregates import (
    _create_inline_table,
    _NamedSeries,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_expression_sql import AggregatePlan, UnsupportedPart, build_aggregate_plan
from tz_ps_expressions import parse_derived_value
from tz_ps_models import Framework, Measure
from tz_ps_models.expressions import AttributeFacts, AttributeKind, Cells, Quantity, Selection
from tz_ps_pypsa import PyPSAFramework

GENERATORS = ("g0", "g1", "g2", "g3")

READ = ("g0", "g2")
"""The components the formula's own filter names."""

TIMESTEPS = 3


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
        if (component_type, attribute) == ("Generator", "efficiency"):
            return AttributeFacts(AttributeKind.INPUT, False)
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
            np.full((len(names), width), 0.5),
            np.ones((len(names), width), dtype=np.bool_),
        )

    def read_references(
        self, component_type: str, attribute: str, names: Sequence[str]
    ) -> list[str | None]:
        return [None for _ in names]

    def list_measure_components(self, measure: Measure) -> list[tuple[str, str]]:
        raise AssertionError("this document holds no measure")

    def read_measure(self, measure: Measure, selection: Selection | None) -> Cells:
        raise AssertionError("this document holds no measure")


def _build_document() -> dict[str, object]:
    """Every generator's p_max_pu inline, and one series of another attribute."""
    return {
        "parameters": [
            *(
                {
                    "component_type": "Generator",
                    "component_name": name,
                    "attribute": "p_max_pu",
                    "values": [0.5] * TIMESTEPS,
                }
                for name in GENERATORS
            ),
            {
                "component_type": "Generator",
                "component_name": "g0",
                "attribute": "p_min_pu",
                "values": [0.1] * TIMESTEPS,
            },
        ]
    }


def _build_plan(text: str) -> AggregatePlan:
    plan = build_aggregate_plan(parse_derived_value(text), _Facts())
    assert not isinstance(plan, UnsupportedPart), plan.reason
    return plan


def _count_inline_rows(plan: AggregatePlan, root: Path) -> list[tuple[str, int]]:
    with _open_connection(DuckdbLimits(64 * 1024 * 1024, root / "tmp")) as connection:
        _create_inline_table(connection, _NamedSeries.build(plan, _build_document()).inline)
        found = connection.execute(
            "SELECT component_name, count(*) FROM inline_series GROUP BY ALL ORDER BY ALL"
        ).fetchall()
    return [(str(name), int(count)) for name, count in found]


def test_the_inline_table_holds_the_components_the_formula_reads(tmp_path: Path) -> None:
    """The filter names g0 and g2, so g1's and g3's values never travel, and neither does
    the other attribute's series."""
    plan = _build_plan("sum(Generator[name in ('g0', 'g2')].p_max_pu)")

    found = _count_inline_rows(plan, tmp_path)

    assert found == [("g0", TIMESTEPS), ("g2", TIMESTEPS)]


def test_the_inline_table_holds_nothing_for_a_formula_over_no_series(tmp_path: Path) -> None:
    """An efficiency is one number per component, which travels with the statement, so this
    formula reads no series and the document's own series stay where they are."""
    plan = _build_plan("sum(Generator.efficiency)")
    assert not [leaf for leaf in plan.stored if not leaf.is_measure]

    assert _count_inline_rows(plan, tmp_path) == []


def test_a_series_of_another_attribute_never_travels(tmp_path: Path) -> None:
    plan = _build_plan("sum(Generator.p_max_pu)")

    found = _count_inline_rows(plan, tmp_path)

    assert [name for name, _ in found] == list(GENERATORS)
    assert sum(count for _, count in found) == len(GENERATORS) * TIMESTEPS
