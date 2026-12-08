"""A formula over a measure reads, of the values held in memory, only the components its
selection names, so a read of two lines of ten thousand holds two lines' numbers."""

from __future__ import annotations

from typing import Any

import tz_ps_pypsa  # noqa: F401  # registers the framework whose measures this reads
from tz_ps_datawarehouse.held_expressions import build_held_rows
from tz_ps_expression_sql import AggregatePlan, build_aggregate_plan
from tz_ps_expressions import build_version_values, parse_derived_value
from tz_ps_models import (
    COMPONENT_KEY,
    RunValueGroup,
    RunValuesQuery,
    RunValueTable,
    SeriesSelection,
)

FRAMEWORK = "pypsa"

TIMESTEPS = ("t0", "t1")

GENERATORS = ("g0", "g1", "g2")


def _build_document() -> dict[str, Any]:
    return {
        "name": "baseline",
        "project_name": "acme",
        "framework_name": FRAMEWORK,
        "timesteps": list(TIMESTEPS),
        "components": [
            {"component_type": "Bus", "name": "north"},
            *({"component_type": "Generator", "name": name, "bus": "north"} for name in GENERATORS),
        ],
        "parameters": [],
    }


class _RunValues:
    """Each generator's supply, and every query the read asked."""

    def __init__(self) -> None:
        self.queries: list[RunValuesQuery] = []

    def read(self, query: RunValuesQuery) -> RunValueTable:
        self.queries.append(query)
        kept = query.filters.get(COMPONENT_KEY, frozenset(GENERATORS))
        return RunValueTable(
            framework_name=FRAMEWORK,
            timesteps=TIMESTEPS,
            groups=tuple(
                RunValueGroup("supply", ("Generator", name), 2.0, (1.0, 1.0))
                for name in GENERATORS
                if name in kept
            ),
        )


def _build_plan(text: str, run_values: _RunValues) -> tuple[AggregatePlan, Any]:
    values = build_version_values(_build_document(), lambda _: {}, run_values.read)
    assert values is not None
    plan = build_aggregate_plan(parse_derived_value(text), values)
    assert isinstance(plan, AggregatePlan), plan
    return plan, values


def test_a_measure_with_a_selection_reads_the_components_it_names() -> None:
    # Arrange
    run_values = _RunValues()
    plan, values = _build_plan("sum(supply(Generator[name in ('g0', 'g2')]))", run_values)
    run_values.queries.clear()

    # Act
    rows = build_held_rows(plan, values)

    # Assert
    assert rows.measures_over_time is not None
    assert sorted(rows.measures_over_time.labels["component_name"]) == ["g0", "g2"]
    assert all(COMPONENT_KEY in query.filters for query in run_values.queries)


def test_a_measure_with_no_selection_reads_every_component_that_holds_it() -> None:
    # Arrange
    run_values = _RunValues()
    plan, values = _build_plan("sum(supply())", run_values)

    # Act
    rows = build_held_rows(plan, values)

    # Assert
    assert rows.measures_over_time is not None
    assert sorted(rows.measures_over_time.labels["component_name"]) == list(GENERATORS)


def test_a_series_whose_selection_matches_no_component_reads_no_series() -> None:
    """An empty list of names in a series selection means every component."""
    # Arrange
    selections: list[SeriesSelection] = []

    def read_series(selection: SeriesSelection) -> dict[Any, Any]:
        selections.append(selection)
        return {}

    values = build_version_values(_build_document(), read_series, _RunValues().read)
    assert values is not None
    plan = build_aggregate_plan(
        parse_derived_value("sum(Generator[name in ('nobody')].p_max_pu)"), values
    )
    assert isinstance(plan, AggregatePlan), plan
    selections.clear()

    # Act
    build_held_rows(plan, values)

    # Assert
    assert selections == []
