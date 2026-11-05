"""Each measure a PyPSA solve stores agrees with PyPSA's own statistics for the same run."""

from __future__ import annotations

import importlib.util
import logging
from collections.abc import Callable
from typing import Any

import pypsa
import pytest
from tz_ps_models import NetworkModel, ObjectKey
from tz_ps_ports import NetworkHandover, SolverDependencies, SolveRequest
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
        SolveRequest("run-1", {}, source, output)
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
        "SELECT component_type, component_name, value FROM read_parquet('handover://run_values') "
        "WHERE kind = 'measure' AND name = ? AND timestep_index IS NULL",
        measure,
    )

    # Assert
    assert {(row[0], row[1]): row[2] for row in stored} == pytest.approx(
        {key: float(value) for key, value in expected.items()}
    )
    assert sum(row[2] for row in stored) == pytest.approx(float(expected.sum()))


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
        "SELECT component_type, component_name, timestep_index, value "
        "FROM read_parquet('handover://run_values') "
        "WHERE name = ? AND timestep_index IS NOT NULL",
        measure,
    )

    # Assert
    assert {(row[0], row[1], row[2]): row[3] for row in stored} == pytest.approx(expected)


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
