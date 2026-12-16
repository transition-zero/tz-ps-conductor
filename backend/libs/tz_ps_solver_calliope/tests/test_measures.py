"""Calliope's measures on a solved one-node network, against what Calliope itself reports
for the same solve: its ``cost`` global expression, its objective, its flow capacities and
its ``total_generation``."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import duckdb
import pandas as pd
import pytest
from tz_ps_calliope import CalliopeFramework
from tz_ps_models import (
    COMPUTED_MEASURES_KEY,
    OBJECTIVE,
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
from tz_ps_solver_calliope import CalliopeSolver, _measures
from tz_ps_solver_calliope._measures import (
    MeasuredOutputs,
    is_measured_series,
    read_constants,
    write_measure_values,
)
from tz_ps_solver_support import (
    HeldSeries,
    open_connection,
    open_run_value_parts,
    read_input_document,
    read_wide_frames,
)
from tz_ps_testing.duckdb_connections import set_connection_recorder
from tz_ps_testing.held_memory import build_held_memory_recorder
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.input_handover import write_input_handover
from tz_ps_testing.series_parquet import write_series_parquet

from tz_ps_conductor.network import Network

_TIMESTEPS = [str(timestep) for timestep in pd.date_range("2005-01-01", periods=4, freq="h")]
_DEMAND = [100.0, 80.0, 60.0, 100.0]
_SUPPLIERS = ("ccgt", "peaker")

_QUERY_LIMIT_BYTES = 256 * 1024**2

_TEXT_COLUMNS = ("kind", "name", "component_type", "component_name", "bus")

_MEASURE_ROWS = (
    "SELECT name, component_type, component_name, timestep_index, value "
    "FROM read_parquet('handover://run_values') WHERE kind = 'measure'"
)


def _build_network() -> NetworkModel:
    """The cheap ccgt is capped at 70, so the dear peaker meets the rest of the demand."""
    network = Network("one-node", "calliope")
    network.set_timesteps(_TIMESTEPS)
    network.add_component("Global", "global", objective="min_cost_optimisation")
    network.add_component("Node", "region1")
    for name, capacity_cost, cap in (("ccgt", 10.0, 70.0), ("peaker", 30.0, 1000.0)):
        network.add_component(
            "Tech",
            name,
            base_tech="supply",
            lifetime=25.0,
            flow_cap_max=cap,
            **{
                "carrier_out[carriers=power]": True,
                "cost_flow_cap[costs=monetary]": capacity_cost,
                "cost_flow_out[costs=monetary]": 0.5,
                "cost_interest_rate[costs=monetary]": 0.1,
            },
        )
        network.add_component("TechNode", f"{name}@region1", tech=name, node="region1")
    network.add_component(
        "Tech", "demand_power", base_tech="demand", **{"carrier_in[carriers=power]": True}
    )
    network.add_component(
        "TechNode",
        "demand_power@region1",
        tech="demand_power",
        node="region1",
        sink_use_equals=_DEMAND,
    )
    network.validate()
    return network.model


@pytest.fixture(scope="module")
def store() -> InMemoryObjectStore:
    return InMemoryObjectStore()


@pytest.fixture(scope="module")
def solved(store: InMemoryObjectStore) -> NetworkHandover:
    source = NetworkHandover(
        store, topology=ObjectKey("in/topology.json"), series=ObjectKey("in/series.parquet")
    )
    write_input_handover(source, _build_network())
    output = NetworkHandover(
        store,
        topology=ObjectKey("out/topology.json"),
        series=ObjectKey("out/series.parquet"),
        run_values=ObjectKey("out/run_values.parquet"),
    )
    solver = CalliopeSolver(SolverDependencies(object_store=store))
    return solver.solve(SolveRequest("run-1", {}, source, output, method="plan"))


def _read_document(written: NetworkHandover) -> dict[str, Any]:
    with written.open_topology_for_read() as stream:
        document: dict[str, Any] = json.loads(stream.read().decode("utf-8"))
    return document


def _read_constant(written: NetworkHandover, component: str, attribute: str) -> float:
    (values,) = [
        parameter["values"]
        for parameter in _read_document(written)["parameters"]
        if parameter["component_name"] == component and parameter["attribute"] == attribute
    ]
    return float(values[0])


def _read_series(written: NetworkHandover, component: str, attribute: str) -> list[float]:
    with open_connection(written, None) as connection:
        rows = connection.execute(
            "SELECT value FROM read_parquet('handover://series') "
            "WHERE component_name = ? AND attribute = ? ORDER BY timestep_index",
            [component, attribute],
        ).fetchall()
    return [float(value) for (value,) in rows]


def _read_totals(written: NetworkHandover, measure: str) -> dict[str, float]:
    with open_connection(written, None) as connection:
        rows = connection.execute(
            "SELECT component_name, value FROM read_parquet('handover://run_values') "
            "WHERE kind = 'measure' AND name = ? AND timestep_index IS NULL",
            [measure],
        ).fetchall()
    return {str(name): float(value) for name, value in rows}


def _read_over_time(written: NetworkHandover, measure: str, component: str) -> list[float]:
    with open_connection(written, None) as connection:
        rows = connection.execute(
            "SELECT value FROM read_parquet('handover://run_values') "
            "WHERE kind = 'measure' AND name = ? AND component_name = ? "
            "AND timestep_index IS NOT NULL ORDER BY timestep_index",
            [measure, component],
        ).fetchall()
    return [float(value) for (value,) in rows]


def _read_computed(written: NetworkHandover) -> set[str]:
    with open_connection(written, None) as connection:
        rows = connection.execute(
            "SELECT decode(value) FROM parquet_kv_metadata('handover://run_values') "
            "WHERE decode(key) = ?",
            [COMPUTED_MEASURES_KEY],
        ).fetchall()
    return {name for (held,) in rows for name in str(held).split(",") if name}


def test_capex_and_opex_add_up_to_calliopes_cost_of_each_tech(solved: NetworkHandover) -> None:
    # Act
    capex, opex = _read_totals(solved, "capex"), _read_totals(solved, "opex")

    # Assert
    for tech in _SUPPLIERS:
        component = f"{tech}@region1"
        cost = _read_constant(solved, component, "cost[costs=monetary]")
        assert capex[component] + opex[component] == pytest.approx(cost, rel=1e-9)


def test_capex_and_opex_add_up_to_the_objective(solved: NetworkHandover) -> None:
    # Act
    total = sum(_read_totals(solved, "capex").values()) + sum(_read_totals(solved, "opex").values())

    # Assert
    assert total == pytest.approx(_read_document(solved)["metadata"][OBJECTIVE], rel=1e-9)


def test_opex_over_time_is_calliopes_operating_cost_of_each_timestep(
    solved: NetworkHandover,
) -> None:
    # Act
    opex = _read_over_time(solved, "opex", "peaker@region1")

    # Assert
    expected = _read_series(solved, "peaker@region1", "cost_operation_variable[costs=monetary]")
    assert opex == pytest.approx(expected)


def test_supply_is_calliopes_total_generation_of_each_tech(solved: NetworkHandover) -> None:
    # Act
    supply = _read_totals(solved, "supply")

    # Assert
    for tech in _SUPPLIERS:
        generated = _read_constant(solved, tech, "total_generation[carriers=power]")
        assert supply[f"{tech}@region1"] == pytest.approx(generated)
    assert _read_over_time(solved, "supply", "ccgt@region1") == pytest.approx(
        [70.0, 70.0, 60.0, 70.0]
    )


def test_withdrawal_is_what_the_demand_takes(solved: NetworkHandover) -> None:
    # Act
    withdrawal = _read_totals(solved, "withdrawal")

    # Assert
    assert withdrawal == {"demand_power@region1": pytest.approx(sum(_DEMAND))}


def test_optimal_capacity_is_the_flow_capacity_a_tech_puts_out(solved: NetworkHandover) -> None:
    # Act
    capacity = _read_totals(solved, "optimal_capacity")

    # Assert
    assert capacity == {
        "ccgt@region1": pytest.approx(70.0),
        "peaker@region1": pytest.approx(30.0),
    }


def test_a_solve_names_every_measure_calliope_provides(solved: NetworkHandover) -> None:
    assert _read_computed(solved) == {
        "optimal_capacity",
        "supply",
        "withdrawal",
        "capex",
        "opex",
    }


def test_a_solve_computes_every_measure_calliope_declares(solved: NetworkHandover) -> None:
    assert _read_computed(solved) == {measure.name for measure in CalliopeFramework().measures}


def _write_solved_version(store: InMemoryObjectStore) -> NetworkHandover:
    """The stored version of the run, as the warehouse's handover writes it: the inputs,
    and the outputs the solve handed over, with a run values object of its own."""
    inputs = NetworkHandover(
        store, topology=ObjectKey("in/topology.json"), series=ObjectKey("in/series.parquet")
    )
    output = NetworkHandover(
        store, topology=ObjectKey("out/topology.json"), series=ObjectKey("out/series.parquet")
    )
    document = _read_document(inputs)
    solved = _read_document(output)
    document["parameters"] += solved["parameters"]
    document["status"] = solved["status"]
    document["metadata"] = solved["metadata"]
    series: dict[SeriesIdentity, list[float | None]] = {}
    for held in (inputs, output):
        with open_connection(held, None) as connection:
            rows = connection.execute(
                "SELECT component_type, component_name, attribute, "
                "list(value ORDER BY timestep_index) FROM read_parquet('handover://series') "
                "GROUP BY ALL"
            ).fetchall()
        for component_type, name, attribute, values in rows:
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


def test_measures_written_later_are_the_solves_own_and_only_those_asked_for(
    store: InMemoryObjectStore, solved: NetworkHandover
) -> None:
    # Arrange
    version = _write_solved_version(store)
    solver = CalliopeSolver(SolverDependencies(object_store=store))

    # Act
    solver.write_measures(MeasuresRequest("run-1", frozenset({"supply", "opex"}), version))

    # Assert
    assert _read_computed(version) == {"supply", "opex"}
    assert _read_totals(version, "supply") == _read_totals(solved, "supply")
    assert _read_totals(version, "opex") == pytest.approx(_read_totals(solved, "opex"))
    assert _read_over_time(version, "opex", "peaker@region1") == pytest.approx(
        _read_over_time(solved, "opex", "peaker@region1")
    )
    assert _read_totals(version, "capex") == {}


def _read_measure_rows(written: NetworkHandover) -> dict[tuple[Any, ...], float]:
    with open_connection(written, None) as connection:
        return {row[:-1]: row[-1] for row in connection.execute(_MEASURE_ROWS).fetchall()}


def test_measures_read_one_timestep_window_at_a_time_are_the_solves_own(
    store: InMemoryObjectStore,
    solved: NetworkHandover,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    version = _write_solved_version(store)
    windows: list[TimestepWindow] = []
    _set_recording_window_builder(monkeypatch, windows)
    # Too little room for one timestep's rows, so each window reads one timestep.
    limits = SolveLimits(_QUERY_LIMIT_BYTES, tmp_path / "spill", _QUERY_LIMIT_BYTES + 1)
    solver = CalliopeSolver(SolverDependencies(object_store=store, limits=limits))
    every_measure = frozenset(measure.name for measure in CalliopeFramework().measures)

    # Act
    solver.write_measures(MeasuresRequest("run-1", every_measure, version))

    # Assert
    assert windows == [TimestepWindow(index, index + 1) for index in range(len(_TIMESTEPS))]
    assert _read_measure_rows(version) == pytest.approx(_read_measure_rows(solved))


def _set_recording_window_builder(
    monkeypatch: pytest.MonkeyPatch, windows: list[TimestepWindow]
) -> None:
    build_windows = _measures._build_windows

    def record_windows(*arguments: Any) -> list[TimestepWindow]:
        built = build_windows(*arguments)
        windows.extend(built)
        return built

    monkeypatch.setattr(_measures, "_build_windows", record_windows)


def test_every_text_column_of_a_part_holds_each_name_once_as_a_category(
    store: InMemoryObjectStore,
    solved: NetworkHandover,  # writes the solve into `store`, which this test reads
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    version = _write_solved_version(store)
    document = read_input_document(version)
    with open_connection(version, None) as connection:
        series = HeldSeries(tuple(read_wide_frames(connection, document.timesteps)))
    outputs = MeasuredOutputs(document.model, read_constants(document.model), series, None)
    frames: list[pd.DataFrame] = []
    with duckdb.connect() as connection, open_run_value_parts(connection, None) as parts:
        monkeypatch.setattr(parts, "write_part", frames.append)

        # Act
        write_measure_values(outputs, parts)

    # Assert
    assert frames
    assert {str(frame[column].dtype) for frame in frames for column in _TEXT_COLUMNS} == {
        "category"
    }


def _write_measure_rows(version: NetworkHandover, series: HeldSeries) -> list[tuple[Any, ...]]:
    model = read_input_document(version).model
    with duckdb.connect() as connection, open_run_value_parts(connection, None) as parts:
        write_measure_values(MeasuredOutputs(model, read_constants(model), series, None), parts)
        paths = [str(path) for path in parts.paths]
        return connection.execute("SELECT * FROM read_parquet(?) ORDER BY ALL", [paths]).fetchall()


def test_the_measures_of_the_declared_series_alone_are_those_of_every_series(
    store: InMemoryObjectStore, solved: NetworkHandover
) -> None:
    # Arrange
    version = _write_solved_version(store)
    timesteps = read_input_document(version).timesteps
    with open_connection(version, None) as connection:
        every = tuple(read_wide_frames(connection, timesteps))
    declared = tuple(
        wide for wide in every if is_measured_series(wide.component_type, wide.attribute)
    )

    # Act
    rows = _write_measure_rows(version, HeldSeries(declared))

    # Assert
    assert len(declared) < len(every)
    assert rows == _write_measure_rows(version, HeldSeries(every))


def test_a_stored_version_s_measures_are_written_through_one_duckdb_connection(
    store: InMemoryObjectStore, solved: NetworkHandover, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    version = _write_solved_version(store)
    opened: list[object] = []
    set_connection_recorder(monkeypatch, opened)

    # Act
    CalliopeSolver(SolverDependencies(object_store=store)).write_measures(
        MeasuresRequest("run-1", frozenset({"supply", "opex"}), version)
    )

    # Assert
    assert len(opened) == 1


def test_a_solve_opens_one_duckdb_connection_for_its_input_and_one_for_what_it_hands_over(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    store = InMemoryObjectStore()
    source = NetworkHandover(
        store, topology=ObjectKey("in/topology.json"), series=ObjectKey("in/series.parquet")
    )
    write_input_handover(source, _build_network())
    output = NetworkHandover(
        store,
        topology=ObjectKey("out/topology.json"),
        series=ObjectKey("out/series.parquet"),
        run_values=ObjectKey("out/run_values.parquet"),
    )
    opened: list[object] = []
    set_connection_recorder(monkeypatch, opened)

    # Act
    CalliopeSolver(SolverDependencies(object_store=store)).solve(
        SolveRequest("run-1", {}, source, output, method="plan")
    )

    # Assert
    assert len(opened) == 2


def test_a_solve_writes_its_solved_series_before_it_sizes_the_measure_windows(
    tmp_path: Path,
) -> None:
    # Arrange
    store = InMemoryObjectStore()
    source = NetworkHandover(
        store, topology=ObjectKey("in/topology.json"), series=ObjectKey("in/series.parquet")
    )
    write_input_handover(source, _build_network())
    output = NetworkHandover(
        store,
        topology=ObjectKey("out/topology.json"),
        series=ObjectKey("out/series.parquet"),
        run_values=ObjectKey("out/run_values.parquet"),
    )
    is_written: list[bool] = []
    limits = SolveLimits(
        64 * 1024**2,
        tmp_path / "spill",
        1024**3,
        read_held_memory_bytes=build_held_memory_recorder(
            store, ObjectKey("out/series.parquet"), is_written
        ),
    )

    # Act
    CalliopeSolver(SolverDependencies(object_store=store, limits=limits)).solve(
        SolveRequest("run-1", {}, source, output, method="plan")
    )

    # Assert
    assert is_written == [True]
