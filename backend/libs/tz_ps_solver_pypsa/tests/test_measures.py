"""Each measure a PyPSA solve stores agrees with PyPSA's own statistics for the same run."""

from __future__ import annotations

import importlib.util
import logging
from collections.abc import Callable
from typing import Any

import pandas as pd
import pypsa
import pytest
from tz_ps_models import COMPUTED_MEASURES_KEY, NetworkModel, ObjectKey
from tz_ps_ports import NetworkHandover, SolverDependencies, SolveRequest
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_solver_pypsa._measures import build_measure_values
from tz_ps_solver_pypsa.solver import PyPSASolver
from tz_ps_solver_pypsa.statics import build_pypsa_network
from tz_ps_solver_support import open_connection
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.input_handover import write_input_handover

requires_pypsa = pytest.mark.skipif(
    importlib.util.find_spec("pypsa") is None, reason="pypsa runtime required"
)

MEASURES = (
    "optimal_capacity",
    "installed_capacity",
    "supply",
    "withdrawal",
    "capex",
    "opex",
    "revenue",
)

OVER_TIME = ("supply", "withdrawal", "opex", "revenue")

CAPACITIES = ("optimal_capacity", "installed_capacity")

SOLVE_NOISE = 1e-4
"""The stored values and PyPSA's come from two solves. A branch's revenue at each port is
thousands, and the ports cancel to a total near zero, where the solves differ by 1e-5."""


def _solve(model: NetworkModel) -> NetworkHandover:
    store = InMemoryObjectStore()
    source = NetworkHandover(
        store, topology=ObjectKey("in/topology.json"), series=ObjectKey("in/series.parquet")
    )
    write_input_handover(source, model)
    output = NetworkHandover(
        store,
        topology=ObjectKey("out/topology.json"),
        series=ObjectKey("out/series.parquet"),
        run_values=ObjectKey("out/run_values.parquet"),
    )
    return PyPSASolver(SolverDependencies(object_store=store)).solve(
        SolveRequest("run-1", {}, source, output, method="optimize")
    )


def _statistics_of(model: NetworkModel) -> pypsa.Network:
    network = build_pypsa_network(model)
    network.optimize(include_objective_constant=False)
    return network


def _read(handover: NetworkHandover, query: str, *parameters: Any) -> list[tuple[Any, ...]]:
    with open_connection(handover, None) as connection:
        return connection.execute(query, list(parameters)).fetchall()


@pytest.fixture(scope="module")
def solved(
    request: pytest.FixtureRequest,
) -> tuple[NetworkHandover, pypsa.Network]:
    build: Callable[..., NetworkModel] = request.getfixturevalue("build_three_node_network")
    logging.getLogger("linopy").setLevel(logging.WARNING)
    return _solve(build()), _statistics_of(build())


@requires_pypsa
@pytest.mark.parametrize("measure", MEASURES)
def test_each_measure_s_total_matches_pypsa_s_statistics(
    solved: tuple[NetworkHandover, pypsa.Network], measure: str
) -> None:
    # Arrange
    handover, network = solved
    expected = getattr(network.statistics, measure)(
        groupby=False, nice_names=False, drop_zero=False
    ).dropna()
    if measure in CAPACITIES:
        expected = expected.drop("Store", level="component")

    # Act
    stored = _read(
        handover,
        "SELECT component_type, component_name, sum(value) "
        "FROM read_parquet('handover://run_values') "
        "WHERE kind = 'measure' AND name = ? AND timestep_index IS NULL GROUP BY ALL",
        measure,
    )

    # Assert
    assert {(row[0], row[1]): row[2] for row in stored} == pytest.approx(
        {key: float(value) for key, value in expected.items()}, abs=SOLVE_NOISE
    )
    assert sum(row[2] for row in stored) == pytest.approx(float(expected.sum()), abs=SOLVE_NOISE)


@requires_pypsa
@pytest.mark.parametrize("measure", OVER_TIME)
def test_an_over_time_measure_s_timesteps_match_pypsa_s_statistics(
    solved: tuple[NetworkHandover, pypsa.Network], measure: str
) -> None:
    # Arrange
    handover, network = solved
    statistic = getattr(network.statistics, measure)
    held = statistic(groupby=False, nice_names=False, drop_zero=False).dropna().index
    over_time = statistic(groupby=False, aggregate_time=False, nice_names=False)
    expected = {
        (component_type, name, position): float(value)
        for (component_type, name), row in over_time.loc[over_time.index.isin(held)]
        .fillna(0.0)
        .iterrows()
        for position, value in enumerate(row)
    }

    # Act
    stored = _read(
        handover,
        "SELECT component_type, component_name, timestep_index, sum(value) "
        "FROM read_parquet('handover://run_values') "
        "WHERE name = ? AND timestep_index IS NOT NULL GROUP BY ALL",
        measure,
    )

    # Assert
    assert {(row[0], row[1], row[2]): row[3] for row in stored} == pytest.approx(
        expected, abs=SOLVE_NOISE
    )


@requires_pypsa
@pytest.mark.parametrize("measure", ["optimal_capacity", "installed_capacity", "capex"])
def test_a_static_measure_holds_its_total_alone(
    solved: tuple[NetworkHandover, pypsa.Network], measure: str
) -> None:
    handover, _ = solved

    found = _read(
        handover,
        "SELECT count(*) FROM read_parquet('handover://run_values') "
        "WHERE name = ? AND timestep_index IS NOT NULL",
        measure,
    )

    assert found == [(0,)]


@requires_pypsa
def test_a_generator_that_did_not_run_has_a_supply_of_zero(
    solved: tuple[NetworkHandover, pypsa.Network],
) -> None:
    # Arrange
    handover, _ = solved

    # Act
    found = _read(
        handover,
        "SELECT value FROM read_parquet('handover://run_values') "
        "WHERE name = 'supply' AND component_name = 'vic_gas' AND timestep_index IS NULL",
    )

    # Assert
    assert found == [(0.0,)]


@requires_pypsa
@pytest.mark.parametrize("measure", CAPACITIES)
def test_a_store_has_no_capacity_row_since_its_capacity_is_energy(
    solved: tuple[NetworkHandover, pypsa.Network], measure: str
) -> None:
    # Arrange
    handover, _ = solved

    # Act
    found = _read(
        handover,
        "SELECT count(*) FROM read_parquet('handover://run_values') "
        "WHERE name = ? AND component_type = 'Store'",
        measure,
    )

    # Assert
    assert found == [(0,)]


@requires_pypsa
@pytest.mark.parametrize("measure", MEASURES)
def test_each_measure_by_bus_matches_pypsa_s_statistics_by_bus(
    solved: tuple[NetworkHandover, pypsa.Network], measure: str
) -> None:
    # Arrange
    handover, network = solved
    statistic = getattr(network.statistics, measure)
    by_bus = statistic(groupby=["bus"], nice_names=False, drop_zero=False)
    if measure in CAPACITIES:
        by_bus = by_bus.drop("Store", level="component")
    expected = by_bus.groupby(level="bus").sum()

    # Act
    stored = _read(
        handover,
        "SELECT bus, sum(value) FROM read_parquet('handover://run_values') "
        "WHERE name = ? AND timestep_index IS NULL GROUP BY bus",
        measure,
    )

    # Assert
    assert dict(stored) == pytest.approx(
        {bus: float(value) for bus, value in expected.items()}, abs=SOLVE_NOISE
    )


@requires_pypsa
def test_the_frame_holds_each_text_column_as_one_categorical(
    solved: tuple[NetworkHandover, pypsa.Network],
) -> None:
    # Arrange
    _, network = solved

    # Act
    frame = build_measure_values(network)

    # Assert
    texts = ("kind", "name", "component_type", "component_name", "bus")
    assert {column: str(frame[column].dtype) for column in texts} == dict.fromkeys(
        texts, "category"
    )


@requires_pypsa
def test_a_solve_names_every_measure_it_computed_one_with_no_rows_included(
    solved: tuple[NetworkHandover, pypsa.Network],
) -> None:
    handover, _ = solved

    found = _read(
        handover,
        "SELECT decode(value) FROM parquet_kv_metadata('handover://run_values') "
        "WHERE decode(key) = ?",
        COMPUTED_MEASURES_KEY,
    )

    assert set(found[0][0].split(",")) == {*MEASURES, "load_weighted_price"}


UNROUNDED = 1e-12

SUMMED = 1e-9


@pytest.fixture(scope="module")
def fractional() -> pypsa.Network:
    """Every solved number here has more than five decimal places, and the weightings differ
    at each snapshot, so a value rounded before or after weighting misses its exact one."""
    logging.getLogger("linopy").setLevel(logging.WARNING)
    weightings = (1.5, 2.5, 0.75)
    return _statistics_of(
        NetworkModel.model_validate(
            {
                "name": "fractional",
                "framework_name": FRAMEWORK_NAME,
                "timesteps": ["t0", "t1", "t2"],
                "snapshot_weightings": {"objective": weightings, "generators": weightings},
                "components": [
                    {"component_type": "Bus", "name": "b"},
                    {
                        "component_type": "Load",
                        "name": "demand",
                        "bus": "b",
                        "p_set": [1 / 3, 2 / 7, 5 / 9],
                    },
                    {
                        "component_type": "Generator",
                        "name": "unit",
                        "bus": "b",
                        "p_nom": 10.0,
                        "marginal_cost": 1 / 7,
                    },
                ],
            }
        )
    )


def _read_frame(frame: pd.DataFrame, measure: str, *, is_total: bool) -> pd.Series:
    rows = frame.loc[(frame["name"] == measure) & frame["timestep_index"].isna().eq(is_total)]
    return rows.groupby(["component_type", "component_name"], observed=True)["value"].sum()


@requires_pypsa
@pytest.mark.parametrize("measure", MEASURES)
def test_each_measure_s_total_is_pypsa_s_unrounded_value(
    fractional: pypsa.Network, measure: str
) -> None:
    # Arrange
    expected = getattr(fractional.statistics, measure)(
        groupby=False, nice_names=False, drop_zero=False, round=0
    ).dropna()
    if measure in CAPACITIES:
        expected = expected.drop("Store", level="component", errors="ignore")

    # Act
    totals = _read_frame(build_measure_values(fractional), measure, is_total=True)

    # Assert
    assert totals.to_dict() == pytest.approx(
        {key: float(value) for key, value in expected.items()}, rel=0, abs=UNROUNDED
    )


@requires_pypsa
@pytest.mark.parametrize("measure", OVER_TIME)
def test_an_over_time_measure_s_timesteps_add_up_to_its_total(
    fractional: pypsa.Network, measure: str
) -> None:
    # Arrange
    frame = build_measure_values(fractional)

    # Act
    summed = _read_frame(frame, measure, is_total=False)

    # Assert
    assert summed.to_dict() == pytest.approx(
        _read_frame(frame, measure, is_total=True).to_dict(), rel=0, abs=SUMMED
    )


@pytest.fixture(scope="module")
def priced() -> pypsa.Network:
    """The price is 10 at t0 and 50 after it. The three ways to weight it give 47.142857
    by the objective weighting and the withdrawal, 43.333333 by the objective weighting
    alone, and 38.0 by the generators weighting and the withdrawal."""
    logging.getLogger("linopy").setLevel(logging.WARNING)
    return _statistics_of(
        NetworkModel.model_validate(
            {
                "name": "priced",
                "framework_name": FRAMEWORK_NAME,
                "timesteps": ["t0", "t1", "t2"],
                "snapshot_weightings": {"objective": (1, 2, 3), "generators": (3, 2, 1)},
                "components": [
                    {"component_type": "Bus", "name": "b"},
                    {"component_type": "Load", "name": "demand", "bus": "b", "p_set": [10, 20, 30]},
                    {
                        "component_type": "Generator",
                        "name": "cheap",
                        "bus": "b",
                        "p_nom": 15.0,
                        "marginal_cost": 10.0,
                    },
                    {
                        "component_type": "Generator",
                        "name": "dear",
                        "bus": "b",
                        "p_nom": 100.0,
                        "marginal_cost": 50.0,
                    },
                ],
            }
        )
    )


@requires_pypsa
def test_a_bus_s_load_weighted_price_weights_by_the_objective_and_the_withdrawal(
    priced: pypsa.Network,
) -> None:
    # Act
    frame = build_measure_values(priced)

    # Assert
    rows = frame.loc[frame["name"] == "load_weighted_price"]
    assert [
        (row.component_type, row.component_name, row.bus, row.timestep_index)
        for row in rows.itertuples()
    ] == [("Bus", "b", "b", pd.NA)]
    assert rows["value"].iloc[0] == pytest.approx(330 / 7, rel=0, abs=UNROUNDED)


@requires_pypsa
def test_a_load_weighted_price_is_pypsa_s_unrounded_value(fractional: pypsa.Network) -> None:
    # Arrange
    expected = fractional.statistics.prices(weighting="load", round=0)

    # Act
    totals = _read_frame(build_measure_values(fractional), "load_weighted_price", is_total=True)

    # Assert
    assert totals.to_dict() == pytest.approx(
        {("Bus", bus): float(value) for bus, value in expected.items()}, rel=0, abs=UNROUNDED
    )
