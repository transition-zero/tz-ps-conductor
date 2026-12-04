"""A measure a run wrote no number for, at one timestep.

``VersionValues`` reads a measure and a series through two readers, and both must mark a
cell with no number the same way. If they did not, the same stored version would answer one
number through the expression engine and another through a compiled aggregate, with nothing
to say which the caller got.
"""

from __future__ import annotations

from typing import Any

import pytest
import tz_ps_pypsa  # noqa: F401  # registers the framework whose value lookup this reads
from tz_ps_models import (
    COMPONENT_KEY,
    COMPONENT_TYPE_KEY,
    Measure,
    RunValueGroup,
    RunValuesQuery,
    RunValueTable,
)

from tz_ps_conductor.derived_value_results import VersionValues, parse_version_values

FRAMEWORK = "pypsa"

TIMESTEPS = ("t0", "t1", "t2", "t3")

SUPPLY = (12.0, None, 36.0, 6.0)
"""What a run wrote for one generator's supply. It holds no number at the second
timestep."""


def _build_document() -> dict[str, Any]:
    return {
        "name": "baseline",
        "project_name": "acme",
        "framework_name": FRAMEWORK,
        "timesteps": list(TIMESTEPS),
        "components": [
            {"component_type": "Bus", "name": "north"},
            {"component_type": "Generator", "name": "g0", "bus": "north"},
        ],
        "parameters": [],
    }


def _read_run_values(query: RunValuesQuery) -> RunValueTable:
    return RunValueTable(
        framework_name=FRAMEWORK,
        timesteps=TIMESTEPS,
        groups=(
            RunValueGroup(
                name="supply",
                group=("Generator", "g0"),
                total=sum(value for value in SUPPLY if value is not None),
                values=SUPPLY,
            ),
        ),
    )


def _get_supply(values: VersionValues) -> Measure:
    """The framework declares the measures, so the version's own framework names it."""
    measure = values.framework.find_measure("supply")
    assert measure is not None
    return measure


def _read_measure_cells() -> Any:
    values = parse_version_values(_build_document(), lambda _: {}, _read_run_values)
    assert values is not None
    return values.read_measure(_get_supply(values), None)


def test_a_measure_holds_no_cell_where_the_run_wrote_no_number() -> None:
    """The reader of a series marks a gap the same way, so a formula over the two agrees."""
    cells = _read_measure_cells()

    assert list(cells.is_held[0]) == [True, False, True, True]


def test_the_grouped_keys_name_the_component(monkeypatch: pytest.MonkeyPatch) -> None:
    """The query the reader sends groups by component type and name, which is what makes a
    component's several rows one cell."""
    sent: list[RunValuesQuery] = []

    def record(query: RunValuesQuery) -> RunValueTable:
        sent.append(query)
        return _read_run_values(query)

    values = parse_version_values(_build_document(), lambda _: {}, record)
    assert values is not None

    values.read_measure(_get_supply(values), None)

    assert sent[0].group_by == (COMPONENT_TYPE_KEY, COMPONENT_KEY)
