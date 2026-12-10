"""A run solved before a measure existed gains it from its stored version, with no solve."""

from __future__ import annotations

import importlib.util
import json
import logging
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pypsa
import pytest
from tz_ps_files_pypsa.pypsa_network import build_pypsa_network
from tz_ps_models import COMPUTED_MEASURES_KEY, NetworkModel, ObjectKey, SeriesIdentity
from tz_ps_ports import (
    MeasuresRequest,
    NetworkHandover,
    SolveLimits,
    SolverDependencies,
    SolveRequest,
)
from tz_ps_solver_pypsa.solver import PyPSASolver
from tz_ps_solver_support import open_connection
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.input_handover import write_input_handover
from tz_ps_testing.series_parquet import write_series_parquet

requires_pypsa = pytest.mark.skipif(
    importlib.util.find_spec("pypsa") is None, reason="pypsa runtime required"
)

ASKED = frozenset({"supply", "revenue", "opex"})

_QUERY_LIMIT_BYTES = 256 * 1024**2

_RUN_VALUE_ROWS = (
    "SELECT name, component_type, component_name, bus, timestep_index, value "
    "FROM read_parquet('handover://run_values')"
)


def _read(handover: NetworkHandover, query: str) -> list[tuple[Any, ...]]:
    with open_connection(handover, None) as connection:
        return connection.execute(query).fetchall()


def _write_solved_version(
    store: InMemoryObjectStore, model: NetworkModel, output: NetworkHandover
) -> NetworkHandover:
    """The stored version of a run, as the warehouse's handover writes it: the inputs, and
    the outputs the solve handed over."""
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


def _write_old_version(model: NetworkModel) -> tuple[InMemoryObjectStore, NetworkHandover]:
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
    return store, _write_solved_version(store, model, output)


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


@requires_pypsa
def test_measures_read_one_timestep_window_at_a_time_are_those_read_whole(
    old_run: tuple[NetworkHandover, pypsa.Network],
    build_three_node_network: Callable[..., NetworkModel],
    tmp_path: Path,
) -> None:
    # Arrange
    store, version = _write_old_version(build_three_node_network())
    # Too little room for one timestep's rows, so each window reads one timestep.
    limits = SolveLimits(_QUERY_LIMIT_BYTES, tmp_path / "spill", _QUERY_LIMIT_BYTES + 1)
    solver = PyPSASolver(SolverDependencies(object_store=store, limits=limits))

    # Act
    solver.write_measures(MeasuresRequest("run-1", ASKED, version))

    # Assert
    whole = {row[:-1]: row[-1] for row in _read(old_run[0], _RUN_VALUE_ROWS)}
    windowed = {row[:-1]: row[-1] for row in _read(version, _RUN_VALUE_ROWS)}
    assert windowed == pytest.approx(whole, rel=1e-9, abs=1e-9)
