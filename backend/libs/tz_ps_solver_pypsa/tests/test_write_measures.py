"""A run solved before a measure existed gains it from its stored version, with no solve."""

from __future__ import annotations

import importlib.util
import json
import logging
from collections.abc import Callable, Collection
from typing import Any

import pypsa
import pytest
from tz_ps_files_pypsa.pypsa_network import build_pypsa_network
from tz_ps_models import (
    COMPUTED_MEASURES_KEY,
    NetworkModel,
    ObjectKey,
    SeriesIdentity,
    TimestepWindow,
)
from tz_ps_ports import (
    MeasuresRequest,
    NetworkHandover,
    SolveLimits,
    SolverDependencies,
    SolveRequest,
)
from tz_ps_pypsa.measures import MEASURES
from tz_ps_solver_pypsa.solver import PyPSASolver
from tz_ps_solver_support import open_connection
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.input_handover import write_input_handover
from tz_ps_testing.series_parquet import write_series_parquet

requires_pypsa = pytest.mark.skipif(
    importlib.util.find_spec("pypsa") is None, reason="pypsa runtime required"
)

ASKED = frozenset({"supply", "revenue", "opex"})

EVERY_MEASURE = frozenset(measure.name for measure in MEASURES)

SUMMED = 1e-9
"""The windows add their totals in another order than PyPSA does."""

_HOLES = (
    (SeriesIdentity("Generator", "north_wind", "p"), 2),
    (SeriesIdentity("Bus", "south", "marginal_price"), 3),
    (SeriesIdentity("Line", "tie", "p0"), 1),
)
"""A missing value in a supply, a price and a flow, each in another window."""

_RUN_VALUE_ROWS = (
    "SELECT name, component_type, component_name, bus, timestep_index, value "
    "FROM read_parquet('handover://run_values')"
)


def _read(handover: NetworkHandover, query: str) -> list[tuple[Any, ...]]:
    with open_connection(handover, None) as connection:
        return connection.execute(query).fetchall()


def _write_solved_version(
    store: InMemoryObjectStore,
    output: NetworkHandover,
    holes: Collection[tuple[SeriesIdentity, int]],
) -> NetworkHandover:
    """The stored version of a run, as the warehouse's handover writes it: the inputs, and
    the outputs the solve handed over, with no value at each of ``holes``."""
    inputs = NetworkHandover(
        store, topology=ObjectKey("in/topology.json"), series=ObjectKey("in/series.parquet")
    )
    with inputs.open_topology_for_read() as stream:
        document = json.loads(stream.read())
    with output.open_topology_for_read() as stream:
        solved = json.loads(stream.read())
    document["parameters"] += solved["parameters"]
    document["status"] = solved["status"]
    document["metadata"] = solved["metadata"]
    series: dict[SeriesIdentity, list[float | None]] = {}
    for held in (inputs, output):
        for component_type, name, attribute, values in _read(
            held,
            "SELECT component_type, component_name, attribute, "
            "list(value ORDER BY timestep_index) FROM read_parquet('handover://series') "
            "GROUP BY ALL",
        ):
            series[SeriesIdentity(component_type, name, attribute)] = values
    for identity, timestep in holes:
        series[identity][timestep] = None
    version = NetworkHandover(
        store,
        topology=ObjectKey("version/topology.json"),
        series=ObjectKey("version/series.parquet"),
        run_values=ObjectKey("version/run_values.parquet"),
    )
    with version.open_topology_for_write() as stream:
        stream.write(json.dumps(document).encode("utf-8"))
    write_series_parquet(version.series, series)
    return version


def _write_old_version(
    model: NetworkModel, holes: Collection[tuple[SeriesIdentity, int]] = ()
) -> tuple[InMemoryObjectStore, NetworkHandover]:
    """The stored version of a run whose solve wrote no run values."""
    logging.getLogger("linopy").setLevel(logging.WARNING)
    store = InMemoryObjectStore()
    source = NetworkHandover(
        store, topology=ObjectKey("in/topology.json"), series=ObjectKey("in/series.parquet")
    )
    write_input_handover(source, model)
    output = NetworkHandover(
        store, topology=ObjectKey("out/topology.json"), series=ObjectKey("out/series.parquet")
    )
    solver = PyPSASolver(SolverDependencies(object_store=store))
    solver.solve(SolveRequest("run-1", {}, source, output, method="optimize"))
    return store, _write_solved_version(store, output, holes)


@pytest.fixture(scope="module")
def old_run(request: pytest.FixtureRequest) -> tuple[NetworkHandover, pypsa.Network]:
    """A run whose solve wrote no run values, and PyPSA's own solve of the same network."""
    build: Callable[..., NetworkModel] = request.getfixturevalue("build_three_node_network")
    store, version = _write_old_version(build())
    PyPSASolver(SolverDependencies(object_store=store)).write_measures(
        MeasuresRequest("run-1", ASKED, version)
    )
    network = build_pypsa_network(build())
    network.optimize(include_objective_constant=False)
    return version, network


@requires_pypsa
def test_only_the_measures_asked_for_are_written(
    old_run: tuple[NetworkHandover, pypsa.Network],
) -> None:
    version, _ = old_run

    names = _read(version, "SELECT DISTINCT name FROM read_parquet('handover://run_values')")

    assert {row[0] for row in names} == ASKED


@requires_pypsa
def test_every_measure_asked_for_is_named_as_computed_one_with_no_rows_included(
    old_run: tuple[NetworkHandover, pypsa.Network],
) -> None:
    version, _ = old_run

    found = _read(
        version,
        "SELECT decode(value) FROM parquet_kv_metadata('handover://run_values') "
        f"WHERE decode(key) = '{COMPUTED_MEASURES_KEY}'",
    )

    assert set(found[0][0].split(",")) == ASKED


@requires_pypsa
@pytest.mark.parametrize("measure", ["supply", "revenue"])
def test_a_measure_worked_out_from_the_stored_version_matches_pypsa_s_statistics(
    old_run: tuple[NetworkHandover, pypsa.Network], measure: str
) -> None:
    # Arrange
    version, network = old_run
    expected = getattr(network.statistics, measure)(
        groupby=False, nice_names=False, drop_zero=False
    ).dropna()

    # Act
    stored = _read(
        version,
        "SELECT component_type, component_name, sum(value) "
        "FROM read_parquet('handover://run_values') "
        f"WHERE name = '{measure}' AND timestep_index IS NULL GROUP BY ALL",
    )

    # Assert
    assert {(row[0], row[1]): row[2] for row in stored} == pytest.approx(
        {key: float(value) for key, value in expected.items()}
    )


def _write_whole_and_windowed(
    store: InMemoryObjectStore,
    version: NetworkHandover,
    limits: SolveLimits,
    recorded_windows: list[TimestepWindow],
) -> tuple[dict[tuple[Any, ...], float], dict[tuple[Any, ...], float]]:
    """Every measure of ``version`` in one window, then in the windows ``limits`` makes, which
    ``recorded_windows`` then holds alone."""
    request = MeasuresRequest("run-1", EVERY_MEASURE, version)
    PyPSASolver(SolverDependencies(object_store=store)).write_measures(request)
    whole = {row[:-1]: row[-1] for row in _read(version, _RUN_VALUE_ROWS)}
    recorded_windows.clear()
    PyPSASolver(SolverDependencies(object_store=store, limits=limits)).write_measures(request)
    return whole, {row[:-1]: row[-1] for row in _read(version, _RUN_VALUE_ROWS)}


def _list_one_timestep_windows(timestep_count: int) -> list[TimestepWindow]:
    return [TimestepWindow(start, start + 1) for start in range(timestep_count)]


@requires_pypsa
@pytest.mark.parametrize("network", ["build_weighted_network", "build_committable_network"])
def test_every_measure_of_a_stored_version_in_one_timestep_windows_is_the_whole_horizon_s(
    network: str,
    request: pytest.FixtureRequest,
    limits_of_one_timestep: SolveLimits,
    recorded_windows: list[TimestepWindow],
) -> None:
    # Arrange
    model: NetworkModel = request.getfixturevalue(network)()
    store, version = _write_old_version(model)

    # Act
    whole, windowed = _write_whole_and_windowed(
        store, version, limits_of_one_timestep, recorded_windows
    )

    # Assert
    assert recorded_windows == _list_one_timestep_windows(len(model.timesteps))
    assert windowed == pytest.approx(whole, rel=SUMMED, abs=SUMMED)


@requires_pypsa
def test_a_stored_series_missing_a_value_gives_the_same_measures_in_any_windows(
    build_weighted_network: Callable[[], NetworkModel],
    limits_of_one_timestep: SolveLimits,
    recorded_windows: list[TimestepWindow],
) -> None:
    # Arrange
    store, version = _write_old_version(build_weighted_network(), _HOLES)

    # Act
    whole, windowed = _write_whole_and_windowed(
        store, version, limits_of_one_timestep, recorded_windows
    )

    # Assert
    assert recorded_windows == _list_one_timestep_windows(6)
    assert windowed == pytest.approx(whole, rel=SUMMED, abs=SUMMED)
