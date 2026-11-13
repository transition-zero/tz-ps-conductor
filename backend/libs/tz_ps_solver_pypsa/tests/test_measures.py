"""Each measure a PyPSA solve stores agrees with PyPSA's own statistics for the same run."""

from __future__ import annotations

import importlib.util
import logging
from collections.abc import Callable
from typing import Any

import pypsa
import pytest
from tz_ps_models import COMPUTED_MEASURES_KEY, NetworkModel, ObjectKey
from tz_ps_ports import NetworkHandover, SolverDependencies, SolveRequest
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

ENERGY_CAPACITIES = ("optimal_energy_capacity", "installed_energy_capacity")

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

    assert set(found[0][0].split(",")) == {*MEASURES, *ENERGY_CAPACITIES}


_STORAGE_UNIT = {
    "component_type": "StorageUnit",
    "name": "vic_hydro",
    "bus": "VIC",
    "p_nom": 50.0,
    "max_hours": 4.0,
}


@pytest.fixture(scope="module")
def solved_with_storage_unit(
    request: pytest.FixtureRequest,
) -> tuple[NetworkHandover, pypsa.Network]:
    build: Callable[..., NetworkModel] = request.getfixturevalue("build_three_node_network")
    logging.getLogger("linopy").setLevel(logging.WARNING)
    return _solve(build(extra=(_STORAGE_UNIT,))), _statistics_of(build(extra=(_STORAGE_UNIT,)))


@requires_pypsa
@pytest.mark.parametrize("measure", ENERGY_CAPACITIES)
def test_an_energy_capacity_holds_each_store_and_storage_unit_in_mwh(
    solved_with_storage_unit: tuple[NetworkHandover, pypsa.Network], measure: str
) -> None:
    # Arrange
    handover, network = solved_with_storage_unit
    expected = getattr(network.statistics, measure.replace("_energy", ""))(
        components=["Store", "StorageUnit"],
        storage=True,
        groupby=False,
        nice_names=False,
        drop_zero=False,
    )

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
    assert {row[1] for row in stored} == {"vic_battery", "vic_hydro"}


@requires_pypsa
def test_the_battery_s_optimal_energy_capacity_is_88_889_mwh(
    solved: tuple[NetworkHandover, pypsa.Network],
) -> None:
    # Arrange
    handover, _ = solved

    # Act
    found = _read(
        handover,
        "SELECT sum(value) FROM read_parquet('handover://run_values') "
        "WHERE name = 'optimal_energy_capacity' AND component_name = 'vic_battery'",
    )

    # Assert
    assert found[0][0] == pytest.approx(88.889, abs=1e-3)


@requires_pypsa
def test_a_storage_unit_s_energy_capacity_is_its_power_times_its_max_hours(
    solved_with_storage_unit: tuple[NetworkHandover, pypsa.Network],
) -> None:
    # Arrange
    handover, _ = solved_with_storage_unit

    # Act
    found = _read(
        handover,
        "SELECT name, sum(value) FROM read_parquet('handover://run_values') "
        "WHERE component_name = 'vic_hydro' AND name LIKE '%energy_capacity' GROUP BY name",
    )

    # Assert
    assert dict(found) == pytest.approx(
        {"optimal_energy_capacity": 200.0, "installed_energy_capacity": 200.0}
    )
