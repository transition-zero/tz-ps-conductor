"""A run solved before a measure existed gains it from its stored version, with no solve."""

from __future__ import annotations

import importlib.util
import json
import logging
from collections.abc import Callable, Collection
from dataclasses import dataclass, field
from pathlib import Path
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
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_pypsa.measures import MEASURES
from tz_ps_solver_pypsa._measures import MeasuredNetwork
from tz_ps_solver_pypsa.solver import PyPSASolver
from tz_ps_solver_support import open_connection, read_input_document, read_wide_frames
from tz_ps_testing.duckdb_connections import set_connection_recorder
from tz_ps_testing.held_memory import build_held_memory_recorder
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


@dataclass(frozen=True)
class _MissingValues:
    """What a stored version leaves out of the series its solve handed over."""

    holes: Collection[tuple[SeriesIdentity, int]] = ()
    absent: Collection[SeriesIdentity] = field(default_factory=tuple)


_RUN_VALUE_ROWS = (
    "SELECT name, component_type, component_name, bus, timestep_index, value "
    "FROM read_parquet('handover://run_values')"
)


def _read(handover: NetworkHandover, query: str) -> list[tuple[Any, ...]]:
    with open_connection(handover, None) as connection:
        return connection.execute(query).fetchall()


def _write_solved_version(
    store: InMemoryObjectStore, output: NetworkHandover, missing: _MissingValues
) -> NetworkHandover:
    """The stored version of a run, as the warehouse's handover writes it: the inputs, and
    the outputs the solve handed over, less what ``missing`` names."""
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
    for identity, timestep in missing.holes:
        series[identity][timestep] = None
    for identity in missing.absent:
        del series[identity]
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
    model: NetworkModel, missing: _MissingValues = _MissingValues()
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
    return store, _write_solved_version(store, output, missing)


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


_DAMAGED = {
    "a value missing": ("build_weighted_network", _MissingValues(holes=_HOLES)),
    "a series absent": (
        "build_committable_network",
        _MissingValues(absent=(SeriesIdentity("Generator", "unit", "start_up"),)),
    ),
}
"""PyPSA's ``opex`` gives no total for the unit or the backup when the unit's ``start_up``
is absent, where the other measures keep both."""

_COMPARED_WITH_PYPSA = ("supply", "withdrawal", "revenue", "opex")

_LAYOUTS: dict[str, Callable[[int], list[TimestepWindow]]] = {
    "one-timestep": _list_one_timestep_windows,
    "two-timestep": lambda count: [
        TimestepWindow(start, min(start + 2, count)) for start in range(0, count, 2)
    ],
    "uneven": lambda count: [
        TimestepWindow(0, 1),
        TimestepWindow(1, count - 1),
        TimestepWindow(count - 1, count),
    ],
}


def _write_damaged_version(
    damage: str, request: pytest.FixtureRequest
) -> tuple[InMemoryObjectStore, NetworkHandover, int]:
    network, missing = _DAMAGED[damage]
    model: NetworkModel = request.getfixturevalue(network)()
    store, version = _write_old_version(model, missing)
    return store, version, len(model.timesteps)


def _write_in_windows(
    store: InMemoryObjectStore,
    version: NetworkHandover,
    windows: list[TimestepWindow],
    monkeypatch: pytest.MonkeyPatch,
) -> dict[tuple[Any, ...], float]:
    monkeypatch.setattr(MeasuredNetwork, "build_windows", lambda _measured, _measures: windows)
    request = MeasuresRequest("run-1", EVERY_MEASURE, version)
    PyPSASolver(SolverDependencies(object_store=store)).write_measures(request)
    return {row[:-1]: row[-1] for row in _read(version, _RUN_VALUE_ROWS)}


def _calculate_pypsa_totals(version: NetworkHandover) -> dict[tuple[Any, ...], float]:
    """PyPSA's own statistics over the whole stored horizon."""
    document = read_input_document(version)
    network = build_pypsa_network(document.model)
    with open_connection(version, None) as connection:
        for wide in read_wide_frames(connection, document.timesteps):
            network.components[wide.component_type].dynamic[wide.attribute] = wide.frame
    return {
        (name, *key, None): float(value)
        for name in _COMPARED_WITH_PYPSA
        for key, value in getattr(network.statistics, name)(
            groupby=["name", "bus"], nice_names=False, drop_zero=False, round=0
        )
        .dropna()
        .items()
    }


@requires_pypsa
@pytest.mark.parametrize("damage", _DAMAGED)
def test_a_stored_version_missing_values_has_pypsa_s_whole_horizon_totals_in_one_window(
    damage: str, request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    store, version, timestep_count = _write_damaged_version(damage, request)
    expected = _calculate_pypsa_totals(version)

    # Act
    written = _write_in_windows(store, version, [TimestepWindow(0, timestep_count)], monkeypatch)

    # Assert
    found = {
        key: value
        for key, value in written.items()
        if key[0] in _COMPARED_WITH_PYPSA and key[-1] is None
    }
    assert found == pytest.approx(expected, rel=SUMMED, abs=SUMMED)


@requires_pypsa
@pytest.mark.parametrize("layout", _LAYOUTS)
@pytest.mark.parametrize("damage", _DAMAGED)
def test_a_stored_version_missing_values_has_the_same_measures_in_each_window_layout(
    damage: str,
    layout: str,
    request: pytest.FixtureRequest,
    monkeypatch: pytest.MonkeyPatch,
    recorded_windows: list[TimestepWindow],
) -> None:
    # Arrange
    store, version, timestep_count = _write_damaged_version(damage, request)
    whole = _write_in_windows(store, version, [TimestepWindow(0, timestep_count)], monkeypatch)
    windows = _LAYOUTS[layout](timestep_count)
    recorded_windows.clear()

    # Act
    windowed = _write_in_windows(store, version, windows, monkeypatch)

    # Assert
    assert recorded_windows == windows
    assert windowed == pytest.approx(whole, rel=SUMMED, abs=SUMMED)


def _write_solve_handovers(
    store: InMemoryObjectStore, model: NetworkModel, run_id: str
) -> SolveRequest:
    source = NetworkHandover(
        store,
        topology=ObjectKey(f"{run_id}/in/topology.json"),
        series=ObjectKey(f"{run_id}/in/series.parquet"),
    )
    write_input_handover(source, model)
    output = NetworkHandover(
        store,
        topology=ObjectKey(f"{run_id}/out/topology.json"),
        series=ObjectKey(f"{run_id}/out/series.parquet"),
        run_values=ObjectKey(f"{run_id}/out/run_values.parquet"),
    )
    return SolveRequest(run_id, {}, source, output, method="optimize")


def _solve_and_read(
    model: NetworkModel, limits: SolveLimits | None, run_id: str
) -> tuple[list[tuple[Any, ...]], dict[tuple[Any, ...], float]]:
    """The solved series and the run values the solve handed over."""
    logging.getLogger("linopy").setLevel(logging.WARNING)
    store = InMemoryObjectStore()
    request = _write_solve_handovers(store, model, run_id)
    PyPSASolver(SolverDependencies(object_store=store, limits=limits)).solve(request)
    series = _read(
        request.output_handover,
        "SELECT * FROM read_parquet('handover://series') ORDER BY ALL",
    )
    run_values = _read(request.output_handover, _RUN_VALUE_ROWS)
    return series, {row[:-1]: row[-1] for row in run_values}


@requires_pypsa
@pytest.mark.parametrize("network", ["build_weighted_network", "build_committable_network"])
def test_a_solve_in_one_timestep_windows_hands_over_what_a_solve_in_one_window_does(
    network: str,
    request: pytest.FixtureRequest,
    limits_of_one_timestep: SolveLimits,
    recorded_windows: list[TimestepWindow],
) -> None:
    # Arrange
    model: NetworkModel = request.getfixturevalue(network)()
    whole_series, whole_values = _solve_and_read(model, None, "whole")
    recorded_windows.clear()

    # Act
    series, values = _solve_and_read(model, limits_of_one_timestep, "windowed")

    # Assert
    assert recorded_windows == _list_one_timestep_windows(len(model.timesteps))
    assert series == whole_series
    assert values == pytest.approx(whole_values, rel=SUMMED, abs=SUMMED)


@requires_pypsa
def test_a_stored_version_s_measures_are_written_through_one_duckdb_connection(
    build_committable_network: Callable[[], NetworkModel], monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    store, version = _write_old_version(build_committable_network())
    opened: list[object] = []
    set_connection_recorder(monkeypatch, opened)

    # Act
    PyPSASolver(SolverDependencies(object_store=store)).write_measures(
        MeasuresRequest("run-1", EVERY_MEASURE, version)
    )

    # Assert
    assert len(opened) == 1


@requires_pypsa
def test_a_solve_opens_one_duckdb_connection_for_its_input_and_one_for_what_it_hands_over(
    build_committable_network: Callable[[], NetworkModel], monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    store = InMemoryObjectStore()
    request = _write_solve_handovers(store, build_committable_network(), "run-1")
    opened: list[object] = []
    set_connection_recorder(monkeypatch, opened)

    # Act
    PyPSASolver(SolverDependencies(object_store=store)).solve(request)

    # Assert
    assert len(opened) == 2


@requires_pypsa
def test_a_solve_writes_its_solved_series_before_it_sizes_the_measure_windows(
    build_committable_network: Callable[[], NetworkModel], tmp_path: Path
) -> None:
    # Arrange
    store = InMemoryObjectStore()
    request = _write_solve_handovers(store, build_committable_network(), "run-1")
    is_written: list[bool] = []
    limits = SolveLimits(
        64 * 1024**2,
        tmp_path / "spill",
        1024**3,
        read_held_memory_bytes=build_held_memory_recorder(
            store, ObjectKey("run-1/out/series.parquet"), is_written
        ),
    )

    # Act
    PyPSASolver(SolverDependencies(object_store=store, limits=limits)).solve(request)

    # Assert
    assert is_written == [True]


def _build_untimed_network() -> NetworkModel:
    return NetworkModel.model_validate(
        {
            "name": "untimed",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": [],
            "components": [
                {"component_type": "Bus", "name": "b"},
                {"component_type": "Load", "name": "demand", "bus": "b", "p_set": 10.0},
                {"component_type": "Generator", "name": "backup", "bus": "b", "p_nom": 200.0},
                {"component_type": "Generator", "name": "unit", "bus": "b", "p_nom": 100.0},
            ],
        }
    )


@requires_pypsa
def test_a_version_with_no_timestep_has_its_measures_over_pypsa_s_one_default_snapshot(
    recorded_windows: list[TimestepWindow],
) -> None:
    """PyPSA gives a network with no timestep one snapshot."""
    # Arrange
    store = InMemoryObjectStore()
    version = NetworkHandover(
        store,
        topology=ObjectKey("version/topology.json"),
        series=ObjectKey("version/series.parquet"),
        run_values=ObjectKey("version/run_values.parquet"),
    )
    write_input_handover(version, _build_untimed_network())

    # Act
    PyPSASolver(SolverDependencies(object_store=store)).write_measures(
        MeasuresRequest("run-1", EVERY_MEASURE, version)
    )

    # Assert
    rows = {row[:-1]: row[-1] for row in _read(version, _RUN_VALUE_ROWS)}
    assert recorded_windows == [TimestepWindow(0, 1)]
    assert {key[-1] for key in rows} == {None, 0}
    assert {key[2]: value for key, value in rows.items() if key[0] == "installed_capacity"} == {
        "backup": 200.0,
        "unit": 100.0,
    }
