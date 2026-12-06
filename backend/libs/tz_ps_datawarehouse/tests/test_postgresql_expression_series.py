"""Which stored series the PostgreSQL warehouse sends to DuckDB for one formula.

The rows it names become arrays in the attached database, so a formula over one component
of thousands must not name the others: the database would answer every one of their
values.
"""

from __future__ import annotations

from collections.abc import Sequence

import numpy as np
import numpy.typing as npt
from tz_ps_datawarehouse.adapters.outbound.postgresql.network_warehouse import _is_read_by
from tz_ps_expression_sql import AggregatePlan, UnsupportedPart, build_aggregate_plan
from tz_ps_expression_sql import build_series_components as build_components
from tz_ps_expressions import parse_derived_value
from tz_ps_models import Framework, Measure, SeriesIdentity
from tz_ps_models.expressions import (
    AttributeFacts,
    AttributeKind,
    Cells,
    Quantity,
    Selection,
)
from tz_ps_pypsa import PyPSAFramework

GENERATORS = ("g0", "g1")

TIMESTEPS = 2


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
        if attribute == "p_max_pu":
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
        raise AssertionError("this test reads no measure")

    def read_measure(self, measure: Measure, selection: Selection | None) -> Cells:
        raise AssertionError("this test reads no measure")


def _build_plan(text: str) -> AggregatePlan:
    plan = build_aggregate_plan(parse_derived_value(text), _Facts())
    assert not isinstance(plan, UnsupportedPart), plan.reason
    return plan


def _is_sent(text: str, name: str) -> bool:
    plan = _build_plan(text)
    return _is_read_by(build_components(plan), SeriesIdentity("Generator", name, "p_max_pu"))


def test_a_series_the_formula_reads_is_sent() -> None:
    assert _is_sent("sum(Generator.p_max_pu)", "g0")


def test_a_series_of_a_component_the_formula_leaves_out_is_not_sent() -> None:
    """The formula names g0 alone, so g1's array answers no cell of it."""
    assert _is_sent("sum(Generator[name in ('g0')].p_max_pu)", "g0")
    assert not _is_sent("sum(Generator[name in ('g0')].p_max_pu)", "g1")


def test_a_series_of_another_attribute_is_not_sent() -> None:
    plan = _build_plan("sum(Generator.p_max_pu)")

    assert not _is_read_by(build_components(plan), SeriesIdentity("Generator", "g0", "p_min_pu"))


def test_a_component_type_spelled_in_another_case_is_sent() -> None:
    """A formula can spell the type in another case than the stored row does."""
    plan = _build_plan("sum(generator.p_max_pu)")

    assert _is_read_by(build_components(plan), SeriesIdentity("Generator", "g0", "p_max_pu"))
