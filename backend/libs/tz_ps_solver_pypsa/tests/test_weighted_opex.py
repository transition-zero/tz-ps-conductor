from __future__ import annotations

import ast
import importlib.util
import inspect
import logging
from collections.abc import Callable
from typing import Any, cast

import pandas as pd
import pypsa
import pypsa.statistics.expressions
import pytest
from tz_ps_files_pypsa.pypsa_network import build_pypsa_network
from tz_ps_models import NetworkModel
from tz_ps_ports import NetworkHandover
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_solver_pypsa._measures import (
    _OPEX_COST_TYPES_BY_WEIGHTING,
    _build_contributions,
    _build_timestep_rows,
)
from tz_ps_solver_pypsa.errors import UnweightedMeasureError
from tz_ps_solver_support import open_connection

requires_pypsa = pytest.mark.skipif(
    importlib.util.find_spec("pypsa") is None, reason="pypsa runtime required"
)

OBJECTIVE = (2.0, 3.0, 1.0, 4.0)

GENERATORS = (3.0, 1.0, 2.0, 5.0)
"""Unlike the objective weighting at every snapshot, so a cost weighted by the wrong one
fails."""

ONCE = (1.0, 1.0, 1.0, 1.0)

SOLVE_NOISE = 1e-6

_COMMITTABLE = {
    "component_type": "Generator",
    "name": "unit",
    "bus": "b",
    "committable": True,
    "p_nom": 100.0,
    "p_min_pu": 0.3,
}
"""Free to run but at no less than 30 MW, so it stops at each demand of 10 MW and starts at
each of 80 MW, from a status of on before the first snapshot."""

COST_TYPES = [
    pytest.param(
        "marginal_cost",
        {"component_type": "Generator", "name": "unit", "bus": "b", "p_nom": 50.0},
        10.0,
        OBJECTIVE,
        id="marginal",
    ),
    pytest.param(
        "marginal_cost_quadratic",
        {"component_type": "Generator", "name": "unit", "bus": "b", "p_nom": 50.0},
        0.5,
        OBJECTIVE,
        id="quadratic",
    ),
    pytest.param(
        "marginal_cost_storage",
        {
            "component_type": "Store",
            "name": "unit",
            "bus": "b",
            "e_nom": 20.0,
            "e_min_pu": 0.5,
            "e_cyclic": True,
        },
        2.0,
        OBJECTIVE,
        id="storage",
    ),
    pytest.param(
        "spill_cost",
        {
            "component_type": "StorageUnit",
            "name": "unit",
            "bus": "b",
            "p_nom": 10.0,
            "max_hours": 1.0,
            "inflow": [50.0, 50.0, 50.0, 50.0],
            "cyclic_state_of_charge": True,
        },
        3.0,
        OBJECTIVE,
        id="spill",
    ),
    pytest.param("stand_by_cost", _COMMITTABLE, 20.0, OBJECTIVE, id="stand-by"),
    pytest.param("start_up_cost", _COMMITTABLE, 300.0, ONCE, id="start-up"),
    pytest.param("shut_down_cost", _COMMITTABLE, 200.0, ONCE, id="shut-down"),
]


def _build_network(unit: dict[str, Any], cost_type: str, cost: float) -> NetworkModel:
    return NetworkModel.model_validate(
        {
            "name": "weighted-opex",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": ["t0", "t1", "t2", "t3"],
            "snapshot_weightings": {"objective": OBJECTIVE, "generators": GENERATORS},
            "components": [
                {"component_type": "Bus", "name": "b"},
                {
                    "component_type": "Load",
                    "name": "demand",
                    "bus": "b",
                    "p_set": [10.0, 80.0, 10.0, 80.0],
                },
                {
                    "component_type": "Generator",
                    "name": "backup",
                    "bus": "b",
                    "p_nom": 200.0,
                    "marginal_cost": 100.0,
                },
                {**unit, cost_type: cost},
            ],
        }
    )


def _read_stored_opex(solved: NetworkHandover, component_type: str) -> list[float]:
    with open_connection(solved, None) as connection:
        rows = connection.execute(
            "SELECT timestep_index, sum(value) FROM read_parquet('handover://run_values') "
            "WHERE name = 'opex' AND component_type = ? AND component_name = 'unit' "
            "AND timestep_index IS NOT NULL GROUP BY ALL ORDER BY timestep_index",
            [component_type],
        ).fetchall()
    return [float(value) for _, value in rows]


@requires_pypsa
@pytest.mark.parametrize(("cost_type", "unit", "cost", "weighting"), COST_TYPES)
def test_each_cost_type_s_contribution_to_opex_is_pypsa_s_value_times_its_weighting(
    cost_type: str,
    unit: dict[str, Any],
    cost: float,
    weighting: tuple[float, ...],
    solve_in_memory: Callable[[NetworkModel], NetworkHandover],
) -> None:
    # Arrange
    logging.getLogger("linopy").setLevel(logging.WARNING)
    model = _build_network(unit, cost_type, cost)
    network = build_pypsa_network(model)
    network.optimize(include_objective_constant=False)
    unweighted = network.statistics.opex(
        cost_types=[cost_type],
        groupby=False,
        groupby_time=False,
        nice_names=False,
        drop_zero=False,
        round=0,
    ).loc[(unit["component_type"], "unit")]
    expected = [float(value) * weight for value, weight in zip(unweighted, weighting, strict=True)]

    # Act
    stored = _read_stored_opex(solve_in_memory(model), unit["component_type"])

    # Assert
    assert stored == pytest.approx(expected, rel=SOLVE_NOISE, abs=SOLVE_NOISE)


@requires_pypsa
def test_a_network_with_no_running_cost_stores_an_opex_of_0(
    solve_in_memory: Callable[[NetworkModel], NetworkHandover],
) -> None:
    # Arrange
    model = NetworkModel.model_validate(
        {
            "name": "free",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": ["t0", "t1"],
            "snapshot_weightings": {"objective": [2.0, 3.0]},
            "components": [
                {"component_type": "Bus", "name": "b"},
                {"component_type": "Load", "name": "demand", "bus": "b", "p_set": 10.0},
                {
                    "component_type": "Generator",
                    "name": "unit",
                    "bus": "b",
                    "p_nom_extendable": True,
                    "capital_cost": 1.0,
                },
            ],
        }
    )

    # Act
    stored = _read_stored_opex(solve_in_memory(model), "Generator")

    # Assert
    assert stored == [0.0, 0.0]


def test_opex_with_no_cost_type_reported_has_no_timestep_values() -> None:
    # Arrange
    def statistic(**arguments: Any) -> pd.DataFrame:
        return pd.DataFrame()

    # Act
    contributions = _build_contributions(pypsa.Network(), "opex", statistic)

    # Assert
    assert _build_timestep_rows("opex", pd.CategoricalDtype(["opex"]), contributions, None).empty


def test_opex_asks_pypsa_once_for_each_weighting() -> None:
    # Arrange
    asked: list[list[str]] = []

    def statistic(cost_types: list[str], **arguments: Any) -> pd.DataFrame:
        asked.append(sorted(cost_types))
        return pd.DataFrame()

    # Act
    _build_contributions(pypsa.Network(), "opex", statistic)

    # Assert
    assert sorted(asked) == [
        ["marginal_cost", "marginal_cost_quadratic", "marginal_cost_storage", "spill_cost"]
        + ["stand_by_cost"],
        ["shut_down_cost", "start_up_cost"],
    ]


def _read_pypsa_opex_cost_types() -> list[str]:
    """PyPSA 1.4 holds its default cost types as a local list in ``opex``, assigned to
    ``cost_types_`` when no cost type is given."""
    tree = ast.parse(inspect.getsource(pypsa.statistics.expressions))
    opex = next(
        node for node in ast.walk(tree) if isinstance(node, ast.FunctionDef) and node.name == "opex"
    )
    assigned = next(
        node
        for node in ast.walk(opex)
        if isinstance(node, ast.Assign)
        and isinstance(node.targets[0], ast.Name)
        and node.targets[0].id == "cost_types_"
        and isinstance(node.value, ast.List)
    )
    return [cast(str, ast.literal_eval(element)) for element in cast(ast.List, assigned.value).elts]


def test_opex_weights_every_cost_type_pypsa_adds_up() -> None:
    # Act
    weighted = [
        cost_type
        for cost_types in _OPEX_COST_TYPES_BY_WEIGHTING.values()
        for cost_type in cost_types
    ]

    # Assert
    assert sorted(weighted) == sorted(_read_pypsa_opex_cost_types())


def test_an_over_time_measure_with_no_weighting_is_refused_by_name() -> None:
    # Arrange
    def statistic(**arguments: Any) -> pd.DataFrame:
        return pd.DataFrame()

    # Act
    with pytest.raises(UnweightedMeasureError) as refused:
        _build_contributions(pypsa.Network(), "curtailment", statistic)

    # Assert
    assert refused.value.measure == "curtailment"
    assert "'curtailment'" in str(refused.value)


@requires_pypsa
def test_start_up_and_shut_down_costs_are_stored_apart_and_opex_still_holds_them(
    solve_in_memory: Callable[[NetworkModel], NetworkHandover],
) -> None:
    # Arrange
    model = _build_network({**_COMMITTABLE, "shut_down_cost": 200.0}, "start_up_cost", 300.0)

    # Act
    solved = solve_in_memory(model)

    # Assert
    with open_connection(solved, None) as connection:
        totals = dict(
            connection.execute(
                "SELECT name, sum(value) FROM read_parquet('handover://run_values') "
                "WHERE name IN ('opex', 'start_up_opex', 'shut_down_opex') "
                "AND component_name = 'unit' AND timestep_index IS NULL GROUP BY name"
            ).fetchall()
        )
        per_timestep = connection.execute(
            "SELECT timestep_index, sum(value) FROM read_parquet('handover://run_values') "
            "WHERE name = 'start_up_opex' AND component_name = 'unit' "
            "AND timestep_index IS NOT NULL GROUP BY ALL ORDER BY timestep_index"
        ).fetchall()
    assert totals["start_up_opex"] == pytest.approx(600.0, abs=SOLVE_NOISE)
    assert totals["shut_down_opex"] == pytest.approx(400.0, abs=SOLVE_NOISE)
    assert totals["opex"] == pytest.approx(1000.0, abs=SOLVE_NOISE)
    assert [value for _, value in per_timestep] == pytest.approx(
        [0.0, 300.0, 0.0, 300.0], abs=SOLVE_NOISE
    )


@requires_pypsa
@pytest.mark.parametrize("name", ["start_up_opex", "shut_down_opex"])
def test_a_component_that_is_not_committable_has_zero_start_up_and_shut_down_opex_rows(
    solve_in_memory: Callable[[NetworkModel], NetworkHandover], name: str
) -> None:
    # Arrange
    model = _build_network(
        {"component_type": "Generator", "name": "unit", "bus": "b", "p_nom": 50.0},
        "marginal_cost",
        1.0,
    )

    # Act
    solved = solve_in_memory(model)

    # Assert
    with open_connection(solved, None) as connection:
        rows = connection.execute(
            "SELECT component_name, timestep_index IS NULL, count(*), sum(value) "
            "FROM read_parquet('handover://run_values') WHERE name = ? "
            "GROUP BY ALL ORDER BY ALL",
            [name],
        ).fetchall()
    assert rows == [
        ("backup", False, 4, 0.0),
        ("backup", True, 1, 0.0),
        ("unit", False, 4, 0.0),
        ("unit", True, 1, 0.0),
    ]
