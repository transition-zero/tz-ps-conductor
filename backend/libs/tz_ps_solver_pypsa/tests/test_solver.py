from __future__ import annotations

import contextlib
import importlib
import importlib.metadata
import importlib.util
import json
import logging
import math
import os
import subprocess
import sys
import threading
import weakref
from collections import namedtuple
from collections.abc import Callable, Iterator, Sequence
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any, override

import pytest
import tz_ps_pypsa  # noqa: F401 -- registers the PyPSA framework so model_validate can build components
from tz_ps_files_pypsa.pypsa_network import build_pypsa_network
from tz_ps_models import (
    DUALS_NOT_REPORTED,
    OBJECTIVE,
    OBJECTIVE_CONSTANT,
    SOLVE_TIME,
    ComponentKey,
    FailureReason,
    Framework,
    InvalidSolveParamsError,
    LogLine,
    LogSource,
    NetworkModel,
    ObjectKey,
)
from tz_ps_models.parameter import ValueKind
from tz_ps_ports import (
    NetworkHandover,
    ObjectNotFoundError,
    SolveError,
    SolveLimits,
    SolverDependencies,
    SolveRequest,
    WritableBinaryStream,
)
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_pypsa.solve_options import HIGHS_SOLVER_OPTIONS, HIPO
from tz_ps_solver_pypsa._input_handover import read_input_handover
from tz_ps_solver_pypsa._optimize_call import (
    build_optimize_arguments,
    build_solver_banner,
    find_default_algorithm,
)
from tz_ps_solver_pypsa.solve import _as_failure_reason
from tz_ps_solver_pypsa.solver import PyPSASolver
from tz_ps_solver_pypsa.statics import SolveMeasurements, build_solved_network
from tz_ps_solver_support import open_connection
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.input_handover import write_input_handover

_GENERATOR = ComponentKey(name="gen_1", component_type="Generator")

_NO_OUTCOME = SolveMeasurements(objective=0.0, seconds=0.0)
"""build_solved_network takes the two numbers it puts in the document; a test that reads a
static back does not care what they are."""


def _pypsa_installed() -> bool:
    return importlib.util.find_spec("pypsa") is not None


requires_pypsa = pytest.mark.skipif(not _pypsa_installed(), reason="pypsa runtime required")


def _single_bus_network(generator_capacity: float) -> NetworkModel:
    """One bus, one load of 500 MW, one generator sized by ``generator_capacity``."""
    return NetworkModel.model_validate(
        {
            "name": "example-1",
            "framework_name": FRAMEWORK_NAME,
            "components": [
                {"component_type": "Bus", "name": "zone_1"},
                {"component_type": "Load", "name": "load_1", "bus": "zone_1", "p_set": 500},
                {
                    "component_type": "Generator",
                    "name": "gen_1",
                    "bus": "zone_1",
                    "p_nom": generator_capacity,
                    "marginal_cost": 10,
                },
            ],
        }
    )


def _expandable_network() -> NetworkModel:
    """The same one bus and 500 MW load, with the generator's capacity to be chosen."""
    model = _single_bus_network(generator_capacity=0)
    generator = model.find_component(ComponentKey(name="gen_1", component_type="Generator"))
    assert generator is not None
    generator.p_nom_extendable = True
    generator.capital_cost = 1
    return model


def test_is_provisioned_reflects_pypsa_availability() -> None:
    assert _solver().is_provisioned() == _pypsa_installed()


def _time_resolved_network() -> NetworkModel:
    model = _single_bus_network(generator_capacity=2000)
    model.timesteps = ("2024-01-01", "2024-01-02", "2024-01-03")
    load = model.find_component(ComponentKey(name="load_1", component_type="Load"))
    assert load is not None
    load.p_set = (100.0, 200.0, 150.0)
    return model


@requires_pypsa
@pytest.mark.parametrize("component_type", ["Link", "Process"])
@pytest.mark.parametrize("attribute", ["start_up_cost", "shut_down_cost"])
def test_a_commitment_cost_series_reaches_the_runtime_network(
    component_type: str, attribute: str
) -> None:
    model = NetworkModel.model_validate(
        {
            "name": "commitment",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": ("t0", "t1", "t2"),
            "components": [
                {"component_type": "Bus", "name": "a"},
                {"component_type": "Bus", "name": "b"},
                {
                    "component_type": component_type,
                    "name": "unit",
                    "bus0": "a",
                    "bus1": "b",
                    "committable": True,
                },
            ],
        }
    )
    unit = model.find_component(ComponentKey(name="unit", component_type=component_type))
    assert unit is not None
    setattr(unit, attribute, (100.0, 200.0, 400.0))
    request = _request_for(model)

    runtime = read_input_handover(request.input_handover, None).network

    held = runtime.components[component_type].dynamic[attribute]["unit"]
    assert [float(value) for value in held] == [100.0, 200.0, 400.0]
    assert list(held.index) == ["t0", "t1", "t2"]


def _solver(gurobi_licence_file: Path | None = None) -> PyPSASolver:
    return PyPSASolver(
        SolverDependencies(
            object_store=InMemoryObjectStore(), gurobi_licence_file=gurobi_licence_file
        )
    )


def _request_for(model: NetworkModel) -> SolveRequest:
    """One store, an input handover written from ``model``, and an output handover."""
    store = InMemoryObjectStore()
    source = NetworkHandover(
        store, topology=ObjectKey("in/topology.json"), series=ObjectKey("in/series.parquet")
    )
    write_input_handover(source, model)
    return SolveRequest(
        "run-1",
        {},
        source,
        NetworkHandover(
            store, topology=ObjectKey("out/topology.json"), series=ObjectKey("out/series.parquet")
        ),
        method="optimize",
    )


def _solved_generator(model: NetworkModel) -> list[dict[str, Any]]:
    """The generator's statics, as the output document carries them."""
    solved = build_pypsa_network(model)
    solved.optimize(include_objective_constant=False)
    document = build_solved_network(model, solved, _NO_OUTCOME).document
    return [
        parameter
        for parameter in document["parameters"]
        if parameter["component_name"] == _GENERATOR.name
        and parameter["component_type"] == _GENERATOR.component_type
    ]


def _written_by(model: NetworkModel) -> NetworkHandover:
    """Solve ``model`` and answer the handover the solve wrote."""
    return _solver().solve(_request_for(model))


def _series_of(
    handover: NetworkHandover, component_type: str, attribute: str, name: str
) -> list[float]:
    """What the solve wrote to parquet, read back the way a warehouse would."""
    with open_connection(handover, None) as connection:
        found = connection.execute(
            "SELECT value FROM read_parquet('handover://series') WHERE component_type = ? "
            "AND attribute = ? AND component_name = ? ORDER BY timestep_index",
            [component_type, attribute, name],
        ).fetchall()
    return [float(value) for (value,) in found]


def _topology_of(handover: NetworkHandover) -> dict[str, Any]:
    with handover.open_topology_for_read() as stream:
        loaded: dict[str, Any] = json.loads(stream.read().decode("utf-8"))
    return loaded


@requires_pypsa
def test_a_solved_series_goes_to_parquet_rather_than_to_values() -> None:
    written = _written_by(_single_bus_network(generator_capacity=2000))

    assert _series_of(written, "Generator", "p", "gen_1") == pytest.approx([500.0])


@requires_pypsa
def test_a_time_resolved_solve_reports_one_value_per_snapshot() -> None:
    written = _written_by(_time_resolved_network())

    dispatch = _series_of(written, "Generator", "p", "gen_1")
    assert dispatch == pytest.approx([100.0, 200.0, 150.0])


@requires_pypsa
def test_a_solved_series_is_not_a_result_parameter() -> None:
    parameters = _solved_generator(_single_bus_network(generator_capacity=2000))

    assert "p" not in {parameter["attribute"] for parameter in parameters}


@requires_pypsa
def test_a_solved_network_carries_the_1_3_0_outputs() -> None:
    """1.3.0's new outputs arrive because the regenerated models declare them, and
    they arrive by two routes: a float lands as a constant parameter, a series goes to
    the handover's parquet instead of becoming one."""
    parameters = _solved_generator(_expandable_network())

    by_attribute = {parameter["attribute"]: parameter for parameter in parameters}
    capital_cost = by_attribute["capital_cost_piecewise_opt"]
    assert capital_cost["value_kind"] == ValueKind.CONSTANT
    # Zero, not a solved cost: this network sets no capital-cost curve. Asserting
    # the value is what stops the line above reading as proof that a solved curve
    # cost came back.
    assert [float(value) for value in capital_cost["values"]] == pytest.approx([0.0])
    assert "marginal_cost_piecewise_opt" not in by_attribute


@requires_pypsa
def test_extract_results_copies_no_input_field() -> None:
    """An input and an output have to stay distinguishable once stored, which copying
    the component's own metadata would end. pypsa's static frame carries both."""
    parameters = _solved_generator(_expandable_network())

    reported = {parameter["attribute"] for parameter in parameters}
    assert reported.isdisjoint({"bus", "p_nom", "marginal_cost", "capital_cost"})


@requires_pypsa
def test_extract_results_reports_only_fields_the_framework_calls_outputs() -> None:
    parameters = _solved_generator(_single_bus_network(generator_capacity=2000))

    framework = Framework.get(FRAMEWORK_NAME)
    outputs = {
        parameter_type.name
        for parameter_type in framework.list_parameter_types("Generator")
        if parameter_type.is_output_field
    }
    assert {parameter["attribute"] for parameter in parameters} <= outputs


@requires_pypsa
def test_solve_reports_the_dispatch_and_the_objective() -> None:
    written = _written_by(_single_bus_network(generator_capacity=2000))

    assert _series_of(written, "Generator", "p", "gen_1") == pytest.approx([500.0])
    # 500 MW at a marginal cost of 10.
    assert _topology_of(written)["metadata"][OBJECTIVE] == pytest.approx(5000.0)


def _expandable_from_existing_capacity() -> NetworkModel:
    """200 MW already built at a capital cost of 100, so PyPSA's constant is 20,000."""
    model = _single_bus_network(generator_capacity=200)
    generator = model.find_component(ComponentKey(name="gen_1", component_type="Generator"))
    assert generator is not None
    generator.p_nom_extendable = True
    generator.capital_cost = 100
    return model


_EXISTING_CAPACITY_COST = 20_000.0
"""The 200 MW already built, at a capital cost of 100."""

_TOTAL_OBJECTIVE_OF_THE_EXPANSION = 55_000.0
"""500 MW built at a capital cost of 100, and 500 MW generated at a marginal cost of 10."""


@requires_pypsa
def test_solve_stores_the_capital_cost_of_existing_capacity_as_the_objective_constant() -> None:
    metadata = _topology_of(_written_by(_expandable_from_existing_capacity()))["metadata"]

    assert metadata[OBJECTIVE_CONSTANT] == pytest.approx(_EXISTING_CAPACITY_COST)
    assert metadata[OBJECTIVE] == pytest.approx(
        _TOTAL_OBJECTIVE_OF_THE_EXPANSION - _EXISTING_CAPACITY_COST
    )


@requires_pypsa
def test_a_run_can_ask_for_the_capital_cost_inside_the_objective() -> None:
    request = replace(
        _request_for(_expandable_from_existing_capacity()),
        params={"include_objective_constant": False},
    )

    metadata = _topology_of(_solver().solve(request))["metadata"]

    assert metadata[OBJECTIVE] == pytest.approx(_TOTAL_OBJECTIVE_OF_THE_EXPANSION)
    assert metadata[OBJECTIVE_CONSTANT] == 0.0


def _committable_network() -> NetworkModel:
    model = _single_bus_network(generator_capacity=2000)
    generator = model.find_component(_GENERATOR)
    assert generator is not None
    generator.committable = True
    generator.p_min_pu = 0.1
    return model


def _list_series_attributes(handover: NetworkHandover) -> set[tuple[str, str]]:
    with open_connection(handover, None) as connection:
        found = connection.execute(
            "SELECT DISTINCT component_type, attribute FROM read_parquet('handover://series')"
        ).fetchall()
    return {(str(component_type), str(attribute)) for component_type, attribute in found}


@requires_pypsa
def test_a_solve_with_integer_variables_writes_no_dual_and_says_why() -> None:
    # Act
    written = _written_by(_committable_network())

    # Assert
    attributes = _list_series_attributes(written)
    assert ("Generator", "p") in attributes
    assert [pair for pair in attributes if pair[1] == "marginal_price" or "mu" in pair[1]] == []
    assert "integer variables" in _topology_of(written)["metadata"][DUALS_NOT_REPORTED]


@requires_pypsa
def test_a_linear_solve_writes_its_duals_and_no_reason_for_their_absence() -> None:
    # Act
    written = _written_by(_single_bus_network(generator_capacity=2000))

    # Assert
    assert _series_of(written, "Bus", "marginal_price", "zone_1") == pytest.approx([10.0])
    assert ("Generator", "mu_upper") in _list_series_attributes(written)
    assert DUALS_NOT_REPORTED not in _topology_of(written)["metadata"]


@requires_pypsa
def test_solve_reports_how_long_it_took() -> None:
    written = _written_by(_single_bus_network(generator_capacity=2000))

    assert float(_topology_of(written)["metadata"][SOLVE_TIME]) >= 0.0


@requires_pypsa
def test_solve_names_the_framework_its_component_types_belong_to() -> None:
    written = _written_by(_single_bus_network(generator_capacity=2000))

    # Compared through the registry, which tidies a name, rather than by spelling.
    assert Framework.get(_topology_of(written)["framework_name"]) is Framework.get(FRAMEWORK_NAME)


@requires_pypsa
def test_solve_indexes_its_values_by_the_snapshot_pypsa_invented() -> None:
    """The input network declares no timesteps, so without this the values would have
    no axis to align to."""
    written = _written_by(_single_bus_network(generator_capacity=2000))

    assert len(_topology_of(written)["timesteps"]) == 1


@requires_pypsa
def test_solve_reports_the_status_of_the_network_it_wrote() -> None:
    """The warehouse reads the status off this document and never off an outcome."""
    written = _written_by(_single_bus_network(generator_capacity=2000))

    assert _topology_of(written)["status"] == "succeeded"


@requires_pypsa
def test_solve_maps_an_infeasible_model_to_a_solve_failure() -> None:
    with pytest.raises(SolveError) as raised:
        _solver().solve(_request_for(_single_bus_network(generator_capacity=100)))

    assert raised.value.reason is FailureReason.INFEASIBLE


@requires_pypsa
def test_an_infeasible_solve_writes_nothing() -> None:
    """It raises before the write, so this is the cheap half of the discard rule."""
    request = _request_for(_single_bus_network(generator_capacity=100))

    with pytest.raises(SolveError):
        _solver().solve(request)

    with pytest.raises(ObjectNotFoundError):
        request.output_handover.open_topology_for_read()


class _RefusingOneKey(InMemoryObjectStore):
    """Writes every object but one, so a solve fails after it has committed the first
    half of its handover."""

    def __init__(self, refused: ObjectKey) -> None:
        super().__init__()
        self._refused = refused

    @contextmanager
    def open_for_write(self, key: ObjectKey) -> Iterator[WritableBinaryStream]:
        if key == self._refused:
            raise RuntimeError("the disk is full")
        with super().open_for_write(key) as stream:
            yield stream


@requires_pypsa
def test_a_write_that_fails_part_way_leaves_no_object_behind() -> None:
    """The topology object is already written and committed when the series write
    raises, so solve has to take it back out itself.

    Without the guard this finds a topology object and no series object, which is a
    handover the warehouse would read as whole.
    """
    series = ObjectKey("out/series.parquet")
    store = _RefusingOneKey(series)
    source = NetworkHandover(
        store, topology=ObjectKey("in/topology.json"), series=ObjectKey("in/series.parquet")
    )
    write_input_handover(source, _single_bus_network(generator_capacity=2000))
    request = SolveRequest(
        "run-1",
        {},
        source,
        NetworkHandover(store, topology=ObjectKey("out/topology.json"), series=series),
        method="optimize",
    )

    # DuckDB wraps a failure raised inside the filesystem, and neither the wrapper type
    # nor its wording is a contract, so this asserts on what the solve leaves behind.
    with pytest.raises(Exception):  # noqa: B017, PT011
        _solver().solve(request)

    with pytest.raises(ObjectNotFoundError):
        request.output_handover.open_topology_for_read()
    with pytest.raises(ObjectNotFoundError):
        request.output_handover.open_series_for_read()


class _WatchingWrites(InMemoryObjectStore):
    """Records, as each object is opened for write, which watched objects are alive."""

    def __init__(self) -> None:
        super().__init__()
        self.watched: dict[str, weakref.ref[Any]] = {}
        self.alive_at_write: dict[ObjectKey, list[str]] = {}

    @contextmanager
    def open_for_write(self, key: ObjectKey) -> Iterator[WritableBinaryStream]:
        self.alive_at_write[key] = [name for name, ref in self.watched.items() if ref() is not None]
        with super().open_for_write(key) as stream:
            yield stream


class _FormattingArguments(logging.Filter):
    @override
    def filter(self, record: logging.LogRecord) -> bool:
        record.msg, record.args = record.getMessage(), None
        return True


@pytest.fixture
def watching_store(monkeypatch: pytest.MonkeyPatch) -> Iterator[_WatchingWrites]:
    """Watches the linopy model and the HiGHS instance of each solve, from the moment
    ``optimize`` returns.

    linopy logs its result, which holds the HiGHS instance, as a record argument, and
    pytest's capture keeps every record. The service's handlers format a record and drop
    it, so linopy's records are formatted before pytest sees them."""
    from pypsa.optimization.optimize import OptimizationAccessor

    store = _WatchingWrites()
    optimize = OptimizationAccessor.__call__

    def watch(self: OptimizationAccessor, **kwargs: Any) -> tuple[str, str]:
        outcome = optimize(self, **kwargs)
        model = self._n.model
        store.watched = {"linopy model": weakref.ref(model)}
        store.watched["HiGHS"] = weakref.ref(model.solver_model)
        return outcome

    monkeypatch.setattr(OptimizationAccessor, "__call__", watch)
    formatting = _FormattingArguments()
    linopy_constants = logging.getLogger("linopy.constants")
    linopy_constants.addFilter(formatting)
    yield store
    linopy_constants.removeFilter(formatting)


@requires_pypsa
def test_the_solver_is_released_before_the_output_handover_is_written(
    watching_store: _WatchingWrites,
) -> None:
    # Arrange
    source = NetworkHandover(
        watching_store,
        topology=ObjectKey("in/topology.json"),
        series=ObjectKey("in/series.parquet"),
    )
    write_input_handover(source, _single_bus_network(generator_capacity=2000))
    written = (ObjectKey("out/topology.json"), ObjectKey("out/series.parquet"))
    output = NetworkHandover(watching_store, topology=written[0], series=written[1])

    # Act
    _solver().solve(SolveRequest("run-1", {}, source, output, method="optimize"))

    # Assert
    assert [watching_store.alive_at_write[key] for key in written] == [[], []]


@requires_pypsa
def test_the_solver_is_released_before_the_output_handover_is_written_with_a_custom_constraint(
    watching_store: _WatchingWrites, build_three_node_network: Callable[..., NetworkModel]
) -> None:
    # Arrange
    source = NetworkHandover(
        watching_store,
        topology=ObjectKey("in/topology.json"),
        series=ObjectKey("in/series.parquet"),
    )
    floor = ("gas_floor", 'Generator[carrier="gas"].p_nom + 5 >= 100')
    write_input_handover(source, build_three_node_network(floor))
    written = (ObjectKey("out/topology.json"), ObjectKey("out/series.parquet"))
    output = NetworkHandover(
        watching_store,
        topology=written[0],
        series=written[1],
        run_values=ObjectKey("out/run_values.parquet"),
    )

    # Act
    _solver().solve(SolveRequest("run-1", {}, source, output, method="optimize"))

    # Assert
    assert [watching_store.alive_at_write[key] for key in written] == [[], []]


def test_ambiguous_infeasibility_maps_to_infeasible() -> None:
    assert _as_failure_reason("infeasible_or_unbounded") is FailureReason.INFEASIBLE


class _KeptLog:
    def __init__(self) -> None:
        self.batches: list[list[LogLine]] = []

    def write(self, lines: Sequence[LogLine]) -> None:
        self.batches.append(list(lines))

    @property
    def lines(self) -> list[LogLine]:
        return [line for batch in self.batches for line in batch]

    def count(self, source: str, fragment: str) -> int:
        return sum(1 for line in self.lines if line.source == source and fragment in line.text)


def _logging_solver(scratch: Path, poll_seconds: float = 1.0) -> PyPSASolver:
    limits = SolveLimits(memory_limit_bytes=536_870_912, spill_directory=scratch)
    return PyPSASolver(
        SolverDependencies(InMemoryObjectStore(), limits, log_poll_seconds=poll_seconds)
    )


@requires_pypsa
def test_a_failed_solve_still_passes_on_the_solvers_output(tmp_path: Path) -> None:
    # Arrange
    log = _KeptLog()
    request = replace(_request_for(_single_bus_network(generator_capacity=100)), log=log)

    # Act
    with pytest.raises(SolveError):
        _logging_solver(tmp_path).solve(request)

    # Assert
    assert log.count(LogSource.SOLVER, "Model status") == 1


@requires_pypsa
@pytest.mark.parametrize("generator_capacity", [2000, 100], ids=["solved", "infeasible"])
def test_the_solvers_scratch_file_is_removed_when_the_solve_ends(
    tmp_path: Path, generator_capacity: float
) -> None:
    # Arrange
    request = _request_for(_single_bus_network(generator_capacity))

    # Act
    with contextlib.suppress(SolveError):
        _logging_solver(tmp_path).solve(request)

    # Assert
    assert list(tmp_path.rglob("*.log")) == []


@pytest.fixture
def refused_log_removal(monkeypatch: pytest.MonkeyPatch) -> None:
    """Refuses to delete a solver log as Windows does while a process holds it open."""
    unlink = Path.unlink

    def refuse(path: Path, missing_ok: bool = False) -> None:
        if path.parent.name == "solver-logs":
            raise PermissionError(32, "The process cannot access the file", str(path))
        unlink(path, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", refuse)


@requires_pypsa
@pytest.mark.usefixtures("refused_log_removal")
def test_a_scratch_file_that_cannot_be_removed_does_not_fail_the_solve(tmp_path: Path) -> None:
    # Arrange
    request = _request_for(_single_bus_network(generator_capacity=2000))

    # Act
    written = _logging_solver(tmp_path).solve(request)

    # Assert
    assert _topology_of(written)["status"] == "succeeded"


@requires_pypsa
@pytest.mark.usefixtures("refused_log_removal")
def test_a_scratch_file_that_cannot_be_removed_is_logged_as_a_warning(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    request = _request_for(_single_bus_network(generator_capacity=2000))

    # Act
    with caplog.at_level(logging.WARNING, logger="tz_ps_solver_pypsa"):
        _logging_solver(tmp_path).solve(request)

    # Assert
    [scratch_file] = tmp_path.rglob("*.log")
    assert [
        record.levelno for record in caplog.records if str(scratch_file) in record.getMessage()
    ] == [logging.WARNING]


@pytest.fixture
def refused_log_read(monkeypatch: pytest.MonkeyPatch) -> None:
    open_ = Path.open

    def refuse(path: Path, *args: Any, **kwargs: Any) -> Any:
        if path.parent.name == "solver-logs":
            raise PermissionError(13, "Permission denied", str(path))
        return open_(path, *args, **kwargs)

    monkeypatch.setattr(Path, "open", refuse)


@requires_pypsa
@pytest.mark.usefixtures("refused_log_read")
def test_a_scratch_file_that_cannot_be_read_does_not_fail_the_solve(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    request = _request_for(_single_bus_network(generator_capacity=2000))

    # Act
    with caplog.at_level(logging.WARNING, logger="tz_ps_solver_pypsa"):
        written = _logging_solver(tmp_path).solve(request)

    # Assert
    assert (_topology_of(written)["status"], {r.levelno for r in caplog.records}) == (
        "succeeded",
        {logging.WARNING},
    )


@requires_pypsa
def test_the_highs_log_file_is_closed_when_the_solve_raises(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    from pypsa.optimization.optimize import OptimizationAccessor
    from tz_ps_solver_pypsa import solve as solve_module

    cleared: list[object] = []
    monkeypatch.setattr(
        solve_module, "_clear_highs_log_file", lambda model, _solver_name: cleared.append(model)
    )

    def explode(self: OptimizationAccessor, **_: object) -> None:
        raise RuntimeError("the solver crashed")

    monkeypatch.setattr(OptimizationAccessor, "__call__", explode)
    request = _request_for(_single_bus_network(generator_capacity=2000))

    # Act
    with pytest.raises(RuntimeError):
        _logging_solver(tmp_path).solve(request)

    # Assert
    assert len(cleared) == 1


def test_creating_the_solver_deletes_every_file_left_in_its_log_directory(
    tmp_path: Path,
) -> None:
    # Arrange
    log_directory = tmp_path / "solver-logs"
    log_directory.mkdir()
    for name in ("a.log", "b.log"):
        (log_directory / name).write_text("a killed solve's output")
    spilled = tmp_path / "spilled.tmp"
    spilled.write_text("")

    # Act
    _logging_solver(tmp_path)

    # Assert
    assert (list(log_directory.iterdir()), spilled.exists()) == ([], True)


def test_creating_the_solver_without_a_log_directory_makes_none(tmp_path: Path) -> None:
    # Act
    _logging_solver(tmp_path)

    # Assert
    assert not (tmp_path / "solver-logs").exists()


def test_a_left_file_that_cannot_be_deleted_is_logged_and_skipped(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    log_directory = tmp_path / "solver-logs"
    log_directory.mkdir()
    held = log_directory / "held.log"
    for path in (held, log_directory / "free.log"):
        path.write_text("")
    unlink = Path.unlink

    def refuse_held(path: Path, missing_ok: bool = False) -> None:
        if path == held:
            raise PermissionError(32, "The process cannot access the file", str(path))
        unlink(path, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", refuse_held)

    # Act
    with caplog.at_level(logging.WARNING, logger="tz_ps_solver_pypsa"):
        _logging_solver(tmp_path)

    # Assert
    assert (list(log_directory.iterdir()), [record.levelno for record in caplog.records]) == (
        [held],
        [logging.WARNING],
    )


@requires_pypsa
def test_output_reaches_the_log_while_the_solve_runs(tmp_path: Path) -> None:
    # Arrange
    log = _KeptLog()
    request = replace(_request_for(_time_resolved_network()), log=log)

    # Act
    _logging_solver(tmp_path, poll_seconds=0.001).solve(request)

    # Assert
    assert len(log.batches) > 1


class _MeetingPoint(logging.Handler):
    """Holds each solve at its first linopy record until all of them reach one, so every
    record after it is emitted while every solve collects."""

    def __init__(self, parties: int) -> None:
        super().__init__()
        self._barrier = threading.Barrier(parties, timeout=60)
        self._met = threading.local()

    def handle(self, record: logging.LogRecord) -> bool:
        # handle, not emit: emit runs under the handler's lock, so the first solve to
        # arrive would hold it and the others could never reach the barrier.
        if not getattr(self._met, "done", False):
            self._met.done = True
            self._barrier.wait()
        return True


@requires_pypsa
def test_concurrent_solves_keep_their_own_pypsa_and_linopy_records(tmp_path: Path) -> None:
    # Arrange
    solves = 4
    logs = [_KeptLog() for _ in range(solves)]
    requests = [
        replace(_request_for(_single_bus_network(generator_capacity=2000)), log=log) for log in logs
    ]
    meeting_point = _MeetingPoint(solves)
    linopy_logger = logging.getLogger("linopy")
    linopy_logger.addHandler(meeting_point)

    # Act
    try:
        with ThreadPoolExecutor(max_workers=solves) as pool:
            list(pool.map(_logging_solver(tmp_path).solve, requests))
    finally:
        linopy_logger.removeHandler(meeting_point)

    # Assert
    for log in logs:
        assert log.count("linopy", "Solve problem using Highs solver") == 1


@pytest.fixture
def optimize_calls(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, object]]:
    """Each call's keyword arguments, before the real optimize runs with them."""
    from pypsa.optimization.optimize import OptimizationAccessor

    calls: list[dict[str, object]] = []
    optimize = OptimizationAccessor.__call__

    def record(self: OptimizationAccessor, **kwargs: Any) -> tuple[str, str]:
        calls.append(kwargs)
        return optimize(self, **kwargs)

    monkeypatch.setattr(OptimizationAccessor, "__call__", record)
    return calls


def _solve_with(params: dict[str, Any], scratch: Path) -> _KeptLog:
    log = _KeptLog()
    request = replace(
        _request_for(_single_bus_network(generator_capacity=2000)), params=params, log=log
    )
    _logging_solver(scratch).solve(request)
    return log


def _arguments_without_log_fn(calls: list[dict[str, object]]) -> list[dict[str, object]]:
    return [{key: value for key, value in call.items() if key != "log_fn"} for call in calls]


_DEFAULT_CALL = {
    "solver_name": "highs",
    "solver_options": {"solver": "hipo"},
    "io_api": "direct",
    "set_names": False,
    "include_objective_constant": True,
    "assign_all_duals": True,
}


@requires_pypsa
def test_a_solve_with_no_params_calls_optimize_with_the_defaults(
    tmp_path: Path, optimize_calls: list[dict[str, object]]
) -> None:
    # Act
    _solve_with({}, tmp_path)

    # Assert
    assert _arguments_without_log_fn(optimize_calls) == [_DEFAULT_CALL]


@pytest.mark.parametrize(
    ("params", "set_names"), [({}, False), ({"pass_names_to_solver": True}, True)]
)
def test_names_go_to_highs_only_when_the_run_asks_for_them(
    params: dict[str, object], set_names: bool
) -> None:
    # Act
    arguments = build_optimize_arguments(params, default_algorithm=HIPO)

    # Assert
    assert arguments["io_api"] == "direct"
    assert arguments["set_names"] is set_names


def test_a_run_without_a_solver_names_highs_and_another_solver_keeps_the_file_route() -> None:
    # Act
    default = build_optimize_arguments({}, default_algorithm=HIPO)
    gurobi = build_optimize_arguments({"solver": "gurobi"}, default_algorithm=HIPO)

    # Assert
    assert default["solver_name"] == "highs"
    assert default["io_api"] == "direct"
    assert gurobi["solver_name"] == "gurobi"
    assert "io_api" not in gurobi
    assert "set_names" not in gurobi


def test_another_solver_gets_no_highs_version_line() -> None:
    # Act
    line = build_solver_banner(
        build_optimize_arguments({"solver": "gurobi"}, default_algorithm=HIPO)
    )

    # Assert
    assert line is None


def _installed_distributions(**versions: str) -> Callable[[str], str]:
    def version(name: str) -> str:
        if name not in versions:
            raise importlib.metadata.PackageNotFoundError(name)
        return versions[name]

    return version


@requires_pypsa
def test_a_highs_banner_names_tz_highs_when_it_is_installed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    import highspy

    monkeypatch.setattr(
        importlib.metadata,
        "version",
        _installed_distributions(**{"tz-highspy": "1.0.0+highs1.16.0"}),
    )

    # Act
    line = build_solver_banner(build_optimize_arguments({}, default_algorithm=HIPO))

    # Assert
    assert line == f"Solving with HiGHS {highspy.Highs().version()} (TZ-HiGHS 1.0.0)"  # type: ignore[no-untyped-call]


@requires_pypsa
def test_a_highs_banner_names_no_tz_highs_without_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    import highspy

    monkeypatch.setattr(importlib.metadata, "version", _installed_distributions())

    # Act
    line = build_solver_banner(build_optimize_arguments({}, default_algorithm=HIPO))

    # Assert
    assert line == f"Solving with HiGHS {highspy.Highs().version()}"  # type: ignore[no-untyped-call]


def test_another_solver_is_never_given_set_names() -> None:
    # Act
    arguments = build_optimize_arguments(
        {"solver": "gurobi", "pass_names_to_solver": True}, default_algorithm=HIPO
    )

    # Assert
    assert "set_names" not in arguments


@requires_pypsa
def test_a_param_the_framework_does_not_offer_never_reaches_pypsa(
    tmp_path: Path, optimize_calls: list[dict[str, object]]
) -> None:
    # Act
    _solve_with({"colour": "blue", "multi_investment_periods": True}, tmp_path)

    # Assert
    assert _arguments_without_log_fn(optimize_calls) == [_DEFAULT_CALL]


@requires_pypsa
def test_a_fix_tick_never_reaches_pypsa(
    tmp_path: Path, optimize_calls: list[dict[str, object]]
) -> None:
    # Act
    _solve_with({"fix_optimal_capacities": True, "fix_optimal_dispatch": True}, tmp_path)

    # Assert
    assert _arguments_without_log_fn(optimize_calls) == [_DEFAULT_CALL]


@requires_pypsa
def test_chosen_params_are_mapped_onto_the_optimize_call(
    tmp_path: Path, optimize_calls: list[dict[str, object]]
) -> None:
    # Arrange
    params: dict[str, Any] = {
        "solver": "highs",
        "algorithm": "ipm",
        "threads": 1,
        "crossover": False,
        "time_limit": 60,
        "mip_gap": 0.01,
        "solver_options": {"presolve": "off", "threads": 4},
        "include_objective_constant": False,
        "assign_all_duals": True,
        "linearized_unit_commitment": False,
        "transmission_losses": 0,
        "compute_infeasibilities": False,
    }

    # Act
    _solve_with(params, tmp_path)

    # Assert
    assert _arguments_without_log_fn(optimize_calls) == [
        {
            "solver_name": "highs",
            "solver_options": {
                "presolve": "off",
                "threads": 1,
                "solver": "ipm",
                "run_crossover": "off",
                "time_limit": 60,
                "mip_rel_gap": 0.01,
            },
            "io_api": "direct",
            "set_names": False,
            "include_objective_constant": False,
            "linearized_unit_commitment": False,
            "transmission_losses": 0,
            "assign_all_duals": True,
            "compute_infeasibilities": False,
        }
    ]


@pytest.fixture
def problem_files(monkeypatch: pytest.MonkeyPatch) -> list[object]:
    """Each file linopy writes the model to, before the real write runs."""
    import linopy

    written: list[object] = []
    to_file = linopy.Model.to_file

    def record(self: linopy.Model, fn: object, *args: Any, **kwargs: Any) -> object:
        written.append(fn)
        return to_file(self, fn, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(linopy.Model, "to_file", record)
    return written


@requires_pypsa
def test_a_highs_solve_writes_no_problem_file(tmp_path: Path, problem_files: list[object]) -> None:
    # Act
    log = _solve_with({}, tmp_path)

    # Assert
    assert problem_files == []
    assert log.count(LogSource.SOLVER, "Model status        : Optimal") == 1


@requires_pypsa
def test_a_real_solve_with_linearized_unit_commitment_passes_the_option_to_pypsa(
    tmp_path: Path, optimize_calls: list[dict[str, object]]
) -> None:
    # Arrange
    model = _single_bus_network(generator_capacity=2000)
    generator = model.find_component(_GENERATOR)
    assert generator is not None
    generator.committable = True
    generator.p_min_pu = 0.1
    request = replace(
        _request_for(model), params={"linearized_unit_commitment": True}, log=_KeptLog()
    )

    # Act
    written = _logging_solver(tmp_path).solve(request)

    # Assert
    assert [call["linearized_unit_commitment"] for call in optimize_calls] == [True]
    assert math.isfinite(_topology_of(written)["metadata"][OBJECTIVE])


@requires_pypsa
def test_an_unchosen_algorithm_runs_hipo(tmp_path: Path) -> None:
    # Presolve removes this network, so HiPO would not start.
    # Act
    log = _solve_with({"solver_options": {"presolve": "off"}}, tmp_path)

    # Assert
    assert log.count(LogSource.SOLVER, "Running HiPO") == 1


def test_a_run_with_no_default_algorithm_leaves_the_choice_to_highs() -> None:
    # Act
    arguments = build_optimize_arguments({}, default_algorithm=None)

    # Assert
    assert "solver_options" not in arguments


@requires_pypsa
def test_a_quadratic_cost_leaves_the_algorithm_to_highs() -> None:
    # Arrange
    import pypsa

    network = pypsa.Network()
    network.add("Bus", "b")
    network.add("Generator", "elastic", bus="b", p_nom=10, marginal_cost_quadratic=0.1)

    # Act
    default = find_default_algorithm(network, (HIPO,))

    # Assert
    assert default is None


@requires_pypsa
def test_a_linear_network_defaults_to_hipo() -> None:
    # Arrange
    import pypsa

    network = pypsa.Network()
    network.add("Bus", "b")
    network.add("Generator", "gas", bus="b", p_nom=10, marginal_cost=60)

    # Act
    default = find_default_algorithm(network, (HIPO,))

    # Assert
    assert default == "hipo"


@requires_pypsa
def test_a_nan_quadratic_cost_counts_as_linear() -> None:
    # Arrange
    import pypsa

    network = pypsa.Network()
    network.set_snapshots(range(2))
    network.add("Bus", "b")
    network.add("Generator", "gas", bus="b", p_nom=10)
    network.add(
        "Generator", "wind", bus="b", p_nom=10, marginal_cost_quadratic=[math.nan, math.nan]
    )
    # add() fills a static NaN with the default, so it is written after.
    network.generators.loc["gas", "marginal_cost_quadratic"] = math.nan

    # Act
    default = find_default_algorithm(network, (HIPO,))

    # Assert
    assert default == "hipo"


@requires_pypsa
def test_a_highs_that_refuses_hipo_gets_no_default_algorithm() -> None:
    # Arrange
    import pypsa

    network = pypsa.Network()
    network.add("Bus", "b")

    # Act
    default = find_default_algorithm(network, ("simplex", "ipm"))

    # Assert
    assert default is None


@requires_pypsa
def test_the_solve_defaults_by_the_algorithms_the_solver_read_when_created(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    import highspy

    monkeypatch.setattr(highspy, "Highs", _HighsWithoutHipo)
    solver = _logging_solver(tmp_path)
    monkeypatch.undo()
    log = _KeptLog()
    request = replace(
        _request_for(_single_bus_network(generator_capacity=2000)),
        params={"solver_options": {"presolve": "off"}},
        log=log,
    )

    # Act
    solver.solve(request)

    # Assert
    assert log.count(LogSource.SOLVER, "Running HiPO") == 0


@requires_pypsa
def test_the_chosen_method_and_threads_reach_highs(tmp_path: Path) -> None:
    # Act
    log = _solve_with(
        {"algorithm": "simplex", "threads": 1, "solver_options": {"presolve": "off"}}, tmp_path
    )

    # Assert
    assert log.count(LogSource.SOLVER, "Running HiPO") == 0
    assert log.count(LogSource.SOLVER, "Simplex   iterations") == 1


@requires_pypsa
def test_ipx_runs_the_ipx_interior_point_without_hipo(tmp_path: Path) -> None:
    # Act
    log = _solve_with({"algorithm": "ipx", "solver_options": {"presolve": "off"}}, tmp_path)

    # Assert
    assert log.count(LogSource.SOLVER, "Running HiPO") == 0
    assert log.count(LogSource.SOLVER, "IPX version") == 1


@requires_pypsa
def test_the_solver_log_opens_with_the_effective_call(tmp_path: Path) -> None:
    # Act
    log = _solve_with({"algorithm": "ipm", "threads": 1}, tmp_path)

    # Assert
    assert log.lines[0].source == LogSource.CONDUCTOR
    assert log.lines[0].text == (
        "Solving with optimize(solver_name='highs', "
        "solver_options={'solver': 'ipm', 'threads': 1}, "
        "io_api='direct', set_names=False, include_objective_constant=True, "
        "assign_all_duals=True)"
    )


def _solve_under_a_memory_limit(
    solve_memory_limit_bytes: int | None,
    scratch: Path,
    visible_memory_bytes: int | None = None,
    params: dict[str, Any] | None = None,
) -> _KeptLog:
    log = _KeptLog()
    limits = SolveLimits(536_870_912, scratch, solve_memory_limit_bytes, visible_memory_bytes)
    solver = PyPSASolver(SolverDependencies(InMemoryObjectStore(), limits, log_poll_seconds=1.0))
    request = replace(
        _request_for(_single_bus_network(generator_capacity=2000)), params=params or {}, log=log
    )
    solver.solve(request)
    return log


@requires_pypsa
def test_a_solve_estimated_over_its_memory_limit_still_runs_and_logs_a_warning(
    tmp_path: Path,
) -> None:
    # Act
    log = _solve_under_a_memory_limit(1024**2, tmp_path)

    # Assert
    assert log.count(LogSource.SOLVER, "Model status") == 1
    assert log.count(LogSource.CONDUCTOR, "This solve may need about") == 1
    assert log.count(LogSource.CONDUCTOR, "more than its 1.0 MiB limit.") == 1


@requires_pypsa
def test_a_solve_estimated_under_its_memory_limit_logs_no_warning(tmp_path: Path) -> None:
    # Act
    log = _solve_under_a_memory_limit(28 * 1024**3, tmp_path)

    # Assert
    assert log.count(LogSource.CONDUCTOR, "This solve may need") == 0


@requires_pypsa
def test_a_solve_with_no_limit_estimated_over_the_machines_memory_warns_of_swap(
    tmp_path: Path,
) -> None:
    # Act
    log = _solve_under_a_memory_limit(None, tmp_path, visible_memory_bytes=1024**2)

    # Assert
    assert log.count(LogSource.SOLVER, "Model status") == 1
    assert (
        log.count(
            LogSource.CONDUCTOR,
            "more than this machine's 1.0 MiB; it may use swap and take a long time.",
        )
        == 1
    )


@requires_pypsa
def test_a_solve_with_no_limit_estimated_under_the_machines_memory_logs_no_warning(
    tmp_path: Path,
) -> None:
    # Act
    log = _solve_under_a_memory_limit(None, tmp_path, visible_memory_bytes=28 * 1024**3)

    # Assert
    assert log.count(LogSource.CONDUCTOR, "This solve may need") == 0


@requires_pypsa
def test_a_solve_with_limits_as_bounds_logs_no_warning(tmp_path: Path) -> None:
    # Act
    log = _solve_under_a_memory_limit(1024**2, tmp_path, params={"limits_as_bounds": True})

    # Assert
    assert log.count(LogSource.SOLVER, "Model status") == 1
    assert log.count(LogSource.CONDUCTOR, "This solve may need") == 0


@requires_pypsa
def test_the_solver_log_of_a_solve_with_no_params_names_todays_call(tmp_path: Path) -> None:
    # Act
    log = _solve_with({}, tmp_path)

    # Assert
    assert log.lines[0].text == (
        "Solving with optimize(solver_name='highs', solver_options={'solver': 'hipo'}, "
        "io_api='direct', set_names=False, include_objective_constant=True, "
        "assign_all_duals=True)"
    )


@requires_pypsa
def test_a_highs_solve_names_the_highs_version_in_the_run_log(tmp_path: Path) -> None:
    # Arrange
    import highspy

    version = highspy.Highs().version()  # type: ignore[no-untyped-call]

    # Act
    log = _solve_with({}, tmp_path)

    # Assert
    assert log.lines[1].source == LogSource.CONDUCTOR
    assert log.lines[1].text == f"Solving with HiGHS {version}"


def _two_bus_network_with_what_pypsa_complains_of() -> NetworkModel:
    """An undefined carrier and a line with no resistance, which PyPSA warns of."""
    return NetworkModel.model_validate(
        {
            "name": "complaints",
            "framework_name": FRAMEWORK_NAME,
            "components": [
                {"component_type": "Bus", "name": "a"},
                {"component_type": "Bus", "name": "b"},
                {"component_type": "Load", "name": "load", "bus": "b", "p_set": 50},
                {
                    "component_type": "Generator",
                    "name": "gen",
                    "bus": "a",
                    "carrier": "gas",
                    "p_nom": 100,
                    "marginal_cost": 10,
                },
                {
                    "component_type": "Line",
                    "name": "line",
                    "bus0": "a",
                    "bus1": "b",
                    "x": 0.1,
                    "r": 0,
                    "s_nom": 100,
                },
            ],
        }
    )


@requires_pypsa
@pytest.mark.parametrize(
    "fragment",
    ["sanitize", "zero r", "not assigned to the network"],
    ids=["undefined carrier", "zero r", "duals not assigned"],
)
def test_the_run_log_omits_pypsa_messages_a_ui_user_cannot_act_on(
    tmp_path: Path, fragment: str
) -> None:
    # Arrange
    log = _KeptLog()
    request = replace(
        _request_for(_two_bus_network_with_what_pypsa_complains_of()),
        params={"assign_all_duals": False},
        log=log,
    )

    # Act
    _logging_solver(tmp_path).solve(request)

    # Assert
    assert log.count("pypsa", fragment) == 0
    assert log.count("linopy", fragment) == 0


@requires_pypsa
@pytest.mark.parametrize(
    "component",
    ["orphan_load", "stiff_line"],
    ids=["undefined bus", "zero reactance"],
)
def test_the_run_log_keeps_the_pypsa_warnings_a_ui_user_can_act_on(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, component: str
) -> None:
    # Arrange
    import pypsa
    from pypsa.optimization.optimize import OptimizationAccessor

    optimize = OptimizationAccessor.__call__

    def complain_then_optimize(self: OptimizationAccessor, **kwargs: Any) -> tuple[str, str]:
        n = pypsa.Network()
        n.add("Bus", ["a", "b"])
        n.add("Load", "orphan_load", bus="nowhere")
        n.add("Line", "stiff_line", bus0="a", bus1="b", x=0, r=0.1)
        n.consistency_check()
        return optimize(self, **kwargs)

    monkeypatch.setattr(OptimizationAccessor, "__call__", complain_then_optimize)
    log = _KeptLog()
    request = replace(_request_for(_single_bus_network(generator_capacity=2000)), log=log)

    # Act
    _logging_solver(tmp_path).solve(request)

    # Assert
    assert log.count("pypsa", component) > 0


@requires_pypsa
def test_the_solver_offers_exactly_the_solvers_installed_here_but_gurobi_without_its_licence(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    import linopy

    declared = Framework.get(FRAMEWORK_NAME).solve_options

    # Act
    offered = _solver().build_solve_options(declared)

    # Assert
    # linopy's own licensed list would open a gurobipy.Env() here.
    others = [name for name in linopy.solvers.available_solvers if name != "gurobi"]
    statuses = linopy.solvers.check_solver_licenses(*others) if others else {}
    assert offered.get_option("solver").list_allowed_values() == tuple(
        name for name in others if statuses[name].ok
    )


@requires_pypsa
def test_no_solve_option_is_described_in_terms_of_linopy() -> None:
    # Arrange
    declared = Framework.get(FRAMEWORK_NAME).solve_options

    # Act
    offered = _solver().build_solve_options(declared)

    # Assert
    assert [o.name for o in offered.options if "linopy" in o.description.lower()] == []


def _install_solvers(
    monkeypatch: pytest.MonkeyPatch, installed: Sequence[str], licensed: Sequence[str]
) -> list[tuple[str, ...]]:
    from linopy import solvers

    probed: list[tuple[str, ...]] = []

    def check_solver_licenses(*names: str) -> dict[str, Any]:
        probed.append(names)
        return {name: solvers.LicenseStatus(name, ok=name in licensed) for name in names}

    monkeypatch.setattr(solvers, "available_solvers", list(installed))
    monkeypatch.setattr(solvers, "check_solver_licenses", check_solver_licenses)
    return probed


def test_an_installed_solver_without_a_licence_is_not_offered(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    _install_solvers(monkeypatch, installed=("highs", "cplex"), licensed=("highs",))
    declared = Framework.get(FRAMEWORK_NAME).solve_options

    # Act
    offered = _solver().build_solve_options(declared)

    # Assert
    assert offered.get_option("solver").list_allowed_values() == ("highs",)


def _find_solver_label(solver: PyPSASolver, value: str) -> str | None:
    declared = Framework.get(FRAMEWORK_NAME).solve_options
    offered = solver.build_solve_options(declared).get_option("solver").allowed_values or ()
    [choice] = [found for found in offered if found.value == value]
    return choice.label


def test_highs_is_named_tz_highs_when_that_build_is_installed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    _install_solvers(monkeypatch, installed=("highs",), licensed=("highs",))
    monkeypatch.setattr(
        importlib.metadata,
        "version",
        _installed_distributions(**{"tz-highspy": "1.0.0+highs1.16.0"}),
    )

    # Act
    label = _find_solver_label(_solver(), "highs")

    # Assert
    assert label == "TZ-HiGHS"


def test_highs_is_named_highs_without_the_tz_build(monkeypatch: pytest.MonkeyPatch) -> None:
    # Arrange
    _install_solvers(monkeypatch, installed=("highs",), licensed=("highs",))
    monkeypatch.setattr(importlib.metadata, "version", _installed_distributions())

    # Act
    label = _find_solver_label(_solver(), "highs")

    # Assert
    assert label == "HiGHS"


def test_the_installed_build_is_read_once_at_creation(monkeypatch: pytest.MonkeyPatch) -> None:
    # Arrange
    _install_solvers(monkeypatch, installed=("highs",), licensed=("highs",))
    monkeypatch.setattr(
        importlib.metadata,
        "version",
        _installed_distributions(**{"tz-highspy": "1.0.0+highs1.16.0"}),
    )
    solver = _solver()

    # Act
    monkeypatch.setattr(importlib.metadata, "version", _installed_distributions())

    # Assert
    assert _find_solver_label(solver, "highs") == "TZ-HiGHS"


def test_the_highs_group_is_named_for_the_installed_build(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    _install_solvers(monkeypatch, installed=("highs",), licensed=("highs",))
    monkeypatch.setattr(
        importlib.metadata,
        "version",
        _installed_distributions(**{"tz-highspy": "1.0.0+highs1.16.0"}),
    )
    declared = Framework.get(FRAMEWORK_NAME).solve_options

    # Act
    offered = _solver().build_solve_options(declared)

    # Assert
    assert offered.get_option("algorithm").group.label == "TZ-HiGHS"


def test_the_solver_description_names_the_installed_highs_build(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    _install_solvers(monkeypatch, installed=("highs",), licensed=("highs",))
    monkeypatch.setattr(
        importlib.metadata,
        "version",
        _installed_distributions(**{"tz-highspy": "1.0.0+highs1.16.0"}),
    )
    declared = Framework.get(FRAMEWORK_NAME).solve_options

    # Act
    offered = _solver().build_solve_options(declared)

    # Assert
    description = offered.get_option("solver").description or ""
    assert description.startswith("TZ-HiGHS comes with Conductor.")


def test_another_solver_is_named_by_the_mapping_the_framework_holds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    _install_solvers(monkeypatch, installed=("cplex", "scip"), licensed=("cplex", "scip"))

    # Act
    solver = _solver()

    # Assert
    assert _find_solver_label(solver, "cplex") == "CPLEX"
    assert _find_solver_label(solver, "scip") is None


@requires_pypsa
def test_each_algorithm_offered_carries_the_label_a_client_shows() -> None:
    # Arrange
    declared = Framework.get(FRAMEWORK_NAME).solve_options

    # Act
    offered = _solver().build_solve_options(declared)

    # Assert
    labels = {
        choice.value: choice.label
        for choice in offered.get_option("algorithm").allowed_values or ()
    }
    assert labels["simplex"] == "Simplex"
    assert labels["hipo"] == "HiPO interior point (hipo)"


def _put_gurobipy_on_path(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    package = tmp_path / "solvers" / "gurobipy"
    package.mkdir(parents=True)
    (package / "__init__.py").write_text("", encoding="utf-8")
    monkeypatch.syspath_prepend(str(package.parent))


def _write_licence(tmp_path: Path) -> Path:
    licence = tmp_path / "gurobi.lic"
    licence.write_text("LICENSEID=1\n", encoding="utf-8")
    return licence


def _list_offered_solvers(solver: PyPSASolver) -> tuple[str, ...]:
    declared = Framework.get(FRAMEWORK_NAME).solve_options
    return solver.build_solve_options(declared).get_option("solver").list_allowed_values()


def test_gurobi_is_offered_while_importable_and_its_licence_file_exists(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    _put_gurobipy_on_path(monkeypatch, tmp_path)
    licence = _write_licence(tmp_path)
    _install_solvers(monkeypatch, installed=("gurobi", "highs"), licensed=("gurobi", "highs"))

    # Act
    offered = _list_offered_solvers(_solver(licence))

    # Assert
    assert offered == ("gurobi", "highs")


def test_gurobi_is_not_offered_on_linopys_word_alone(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    _put_gurobipy_on_path(monkeypatch, tmp_path)
    _install_solvers(monkeypatch, installed=("gurobi", "highs"), licensed=("gurobi", "highs"))

    # Act
    offered = _list_offered_solvers(_solver())

    # Assert
    assert offered == ("highs",)


def test_the_offer_of_gurobi_follows_its_licence_file_between_two_builds(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    _put_gurobipy_on_path(monkeypatch, tmp_path)
    licence = _write_licence(tmp_path)
    _install_solvers(monkeypatch, installed=("highs",), licensed=("highs",))
    solver = _solver(licence)

    # Act
    licence.unlink()
    without = _list_offered_solvers(solver)
    licence.write_text("LICENSEID=1\n", encoding="utf-8")
    restored = _list_offered_solvers(solver)

    # Assert
    assert (without, restored) == (("highs",), ("gurobi", "highs"))


def test_the_solver_is_created_and_offers_the_installed_solvers_without_linopys_licence_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    from linopy import solvers

    _install_solvers(monkeypatch, installed=("gurobi", "highs"), licensed=("gurobi", "highs"))
    monkeypatch.delattr(solvers, "check_solver_licenses")

    # Act
    offered = _list_offered_solvers(_solver())

    # Assert
    assert offered == ("highs",)


def test_a_folder_is_not_a_gurobi_licence_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    _put_gurobipy_on_path(monkeypatch, tmp_path)
    _install_solvers(monkeypatch, installed=("gurobi", "highs"), licensed=("gurobi", "highs"))

    # Act
    offered = _list_offered_solvers(_solver(tmp_path))

    # Assert
    assert offered == ("highs",)


def test_gurobi_is_not_offered_when_gurobipy_cannot_be_imported(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    find_spec = importlib.util.find_spec

    def find_spec_without_gurobipy(name: str, package: str | None = None) -> Any:
        return None if name == "gurobipy" else find_spec(name, package)

    monkeypatch.setattr(importlib.util, "find_spec", find_spec_without_gurobipy)
    licence = _write_licence(tmp_path)
    _install_solvers(monkeypatch, installed=("gurobi", "highs"), licensed=("gurobi", "highs"))

    # Act
    offered = _list_offered_solvers(_solver(licence))

    # Assert
    assert offered == ("highs",)


def test_no_licence_is_probed_when_gurobi_is_the_only_solver_installed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    probed = _install_solvers(monkeypatch, installed=("gurobi",), licensed=("gurobi",))

    # Act
    offered = _list_offered_solvers(_solver())

    # Assert
    assert (offered, probed) == ((), [])


_GUROBIPY_THAT_RECORDS = """
from pathlib import Path

Path({marker!r}).write_text("imported", encoding="utf-8")


class Env:
    def __init__(self, *args, **kwargs):
        Path({marker!r}).write_text("Env opened", encoding="utf-8")
        raise RuntimeError("no Gurobi licence server here")
"""

_LIST_THE_OFFERED_SOLVERS = """
import os
from pathlib import Path

from tz_ps_models import Framework
from tz_ps_ports import SolverDependencies
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_solver_pypsa.solver import PyPSASolver
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

solver = PyPSASolver(
    SolverDependencies(
        object_store=InMemoryObjectStore(), gurobi_licence_file=Path(os.environ["LICENCE_FILE"])
    )
)
declared = Framework.get(FRAMEWORK_NAME).solve_options
print(",".join(solver.build_solve_options(declared).get_option("solver").list_allowed_values()))
"""


@requires_pypsa
def test_creating_the_solver_and_listing_its_options_never_touches_gurobipy(
    tmp_path: Path,
) -> None:
    # Arrange
    marker = tmp_path / "gurobipy-touched"
    package = tmp_path / "recording" / "gurobipy"
    package.mkdir(parents=True)
    (package / "__init__.py").write_text(
        _GUROBIPY_THAT_RECORDS.format(marker=str(marker)), encoding="utf-8"
    )
    licence = tmp_path / "gurobi.lic"
    licence.write_text("LICENSEID=1\n", encoding="utf-8")
    environment = {
        **os.environ,
        "PYTHONPATH": str(package.parent),
        "LICENCE_FILE": str(licence),
    }

    # Act
    # In a process of its own, because linopy caches which solvers are installed and
    # licensed, and the gurobipy it first imported, for the process.
    completed = subprocess.run(
        [sys.executable, "-c", _LIST_THE_OFFERED_SOLVERS],
        capture_output=True,
        text=True,
        check=True,
        env=environment,
    )

    # Assert
    assert completed.stdout.splitlines()[-1].split(",")[0] == "gurobi"
    assert not marker.exists(), marker.read_text(encoding="utf-8")


class _HighsWithoutIpm:
    """A HiGHS built without the features one method needs."""

    def setOptionValue(self, name: str, value: object) -> object:
        import highspy

        refused = (name, value) == ("solver", "ipm")
        return highspy.HighsStatus.kError if refused else highspy.HighsStatus.kOk


@pytest.fixture
def highs_without_ipm(monkeypatch: pytest.MonkeyPatch) -> None:
    import highspy

    monkeypatch.setattr(highspy, "Highs", _HighsWithoutIpm)


class _HighsWithoutHipo:
    """A HiGHS installed without highspy-extras."""

    def setOptionValue(self, name: str, value: object) -> object:
        import highspy

        refused = (name, value) == ("solver", "hipo")
        return highspy.HighsStatus.kError if refused else highspy.HighsStatus.kOk


@requires_pypsa
@pytest.mark.usefixtures("highs_without_ipm")
def test_an_algorithm_the_installed_highs_refuses_is_not_offered() -> None:
    # Arrange
    declared = Framework.get(FRAMEWORK_NAME).solve_options

    # Act
    offered = _solver().build_solve_options(declared)

    # Assert
    assert offered.get_option("algorithm").list_allowed_values() == (
        "simplex",
        "ipx",
        "hipo",
        "pdlp",
    )


@requires_pypsa
@pytest.mark.usefixtures("highs_without_ipm")
def test_the_algorithm_description_names_only_the_algorithms_offered() -> None:
    # Arrange
    declared = Framework.get(FRAMEWORK_NAME).solve_options

    # Act
    offered = _solver().build_solve_options(declared)

    # Assert
    assert offered.get_option("algorithm").description == (
        "The HiGHS algorithm: simplex, the IPX interior point (ipx), the HiPO interior point "
        "(hipo) or first-order PDLP (pdlp). The default is the HiPO interior point (hipo), "
        "except with a quadratic cost, where HiGHS chooses."
    )
    assert offered.get_option("algorithm").default is None


def test_the_algorithm_description_leaves_the_choice_to_highs_without_hipo() -> None:
    from tz_ps_pypsa.solve_options import build_algorithm_description

    assert build_algorithm_description(("simplex", "ipm", "ipx", "pdlp")) == (
        "The HiGHS algorithm: simplex, interior point, HiPO where it is installed (ipm), "
        "the IPX interior point (ipx) or first-order PDLP (pdlp). Left unchosen, HiGHS chooses."
    )


@requires_pypsa
@pytest.mark.usefixtures("highs_without_ipm")
def test_an_algorithm_the_installed_highs_refuses_is_refused_before_the_solve() -> None:
    # Arrange
    offered = _solver().build_solve_options(Framework.get(FRAMEWORK_NAME).solve_options)

    # Act
    with pytest.raises(InvalidSolveParamsError) as refused:
        offered.validate_params({"algorithm": "ipm"})

    # Assert
    assert [failure.param for failure in refused.value.failures] == ["algorithm"]


@requires_pypsa
def test_an_allowed_raw_option_reaches_highs(tmp_path: Path) -> None:
    # Act
    log = _solve_with({"solver_options": {"presolve": "off"}}, tmp_path)

    # Assert
    assert log.count(LogSource.SOLVER, "Solving LP without presolve or useful basis") == 1


@requires_pypsa
def test_a_raw_option_outside_the_allowed_keys_never_reaches_highs(tmp_path: Path) -> None:
    # Arrange
    solution = tmp_path / "solution.txt"

    # Act
    _solve_with(
        {"solver_options": {"write_solution_to_file": True, "solution_file": str(solution)}},
        tmp_path,
    )

    # Assert
    assert not solution.exists()


@requires_pypsa
def test_every_allowed_raw_option_is_an_option_of_the_installed_highs() -> None:
    # Arrange
    import highspy

    highs = highspy.Highs()  # type: ignore[no-untyped-call]

    # Act
    unknown = [
        name
        for name in HIGHS_SOLVER_OPTIONS
        if highs.getOptionValue(name)[0] != highspy.HighsStatus.kOk
    ]

    # Assert
    assert unknown == []


@requires_pypsa
def test_a_solve_by_another_solver_reports_its_own_outcome(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    from pypsa.optimization.optimize import OptimizationAccessor

    CbcModel = namedtuple("CbcModel", ["mip_gap", "runtime"])

    def solve_with_cbc(self: OptimizationAccessor, **_: object) -> tuple[str, str]:
        # linopy keeps a namedtuple, not a HiGHS instance, as CBC's solver model.
        self._n._model = SimpleNamespace(solver_model=CbcModel(None, 0.1))  # type: ignore[assignment]
        return "warning", "infeasible"

    monkeypatch.setattr(OptimizationAccessor, "__call__", solve_with_cbc)
    request = replace(
        _request_for(_single_bus_network(generator_capacity=2000)), params={"solver": "cbc"}
    )

    # Act
    with pytest.raises(SolveError) as raised:
        _logging_solver(tmp_path).solve(request)

    # Assert
    assert raised.value.reason is FailureReason.INFEASIBLE


@requires_pypsa
@pytest.mark.parametrize(
    ("condition", "reason"),
    [
        ("time_limit", FailureReason.TIMED_OUT),
        ("iteration_limit", FailureReason.SOLVER_ERROR),
        ("terminated_by_limit", FailureReason.SOLVER_ERROR),
        ("suboptimal", FailureReason.SOLVER_ERROR),
        ("imprecise", FailureReason.SOLVER_ERROR),
    ],
)
def test_a_solve_that_stops_short_of_optimal_with_a_solution_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, condition: str, reason: FailureReason
) -> None:
    # Arrange
    from pypsa.optimization.optimize import OptimizationAccessor

    optimize = OptimizationAccessor.__call__

    def stop_short(self: OptimizationAccessor, **kwargs: Any) -> tuple[str, str]:
        # linopy answers "ok" for each of these conditions, with the solution assigned.
        optimize(self, **kwargs)
        return "ok", condition

    monkeypatch.setattr(OptimizationAccessor, "__call__", stop_short)
    request = _request_for(_single_bus_network(generator_capacity=2000))

    # Act
    with pytest.raises(SolveError) as raised:
        _logging_solver(tmp_path).solve(request)

    # Assert
    assert raised.value.reason is reason


def _unit_commitment_network() -> NetworkModel:
    """Twelve committable generators over a day, which HiGHS stops at a gap of a few
    percent under a tolerance of 50%. The numbers are arbitrary but spread out: a smaller or
    more regular network solves to a gap of 0% at the root, and then tests nothing."""
    hours = range(24)
    generators = [
        {
            "component_type": "Generator",
            "name": f"gen_{index}",
            "bus": "zone_1",
            "p_nom": 60 + 37 * ((index * 5) % 11),
            "p_min_pu": 0.25 + 0.05 * ((index * 3) % 7),
            "marginal_cost": 10 + 1.7 * ((index * 7) % 13),
            "start_up_cost": 300 + 410 * ((index * 11) % 9),
            "min_up_time": 1 + index % 4,
            "min_down_time": 1 + (index * 3) % 4,
            "committable": True,
        }
        for index in range(12)
    ]
    return NetworkModel.model_validate(
        {
            "name": "unit-commitment",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": tuple(f"h{hour}" for hour in hours),
            "components": [
                {"component_type": "Bus", "name": "zone_1"},
                {
                    "component_type": "Load",
                    "name": "load_1",
                    "bus": "zone_1",
                    "p_set": [
                        900 + 600 * math.sin(hour / 24 * 2 * math.pi) + 97 * ((hour * 7) % 5)
                        for hour in hours
                    ],
                },
                *generators,
            ],
        }
    )


@requires_pypsa
def test_a_mip_that_stops_at_its_gap_succeeds(tmp_path: Path) -> None:
    # Arrange
    log = _KeptLog()
    request = replace(_request_for(_unit_commitment_network()), params={"mip_gap": 0.5}, log=log)

    # Act
    written = _logging_solver(tmp_path).solve(request)

    # Assert
    gaps = [
        line.text.split()[1]
        for line in log.lines
        if line.source == LogSource.SOLVER and line.text.strip().startswith("Gap ")
    ]
    assert _topology_of(written)["status"] == "succeeded"
    assert gaps != [] and gaps[-1] != "0%"


def test_another_solver_is_named_and_given_no_highs_option() -> None:
    # Act
    arguments = build_optimize_arguments(
        {
            "solver": "gurobi",
            "algorithm": "ipm",
            "threads": 4,
            "crossover": True,
            "time_limit": 60,
            "mip_gap": 0.01,
            "solver_options": {"presolve": "off"},
        },
        default_algorithm=HIPO,
    )

    # Assert
    assert arguments == {
        "solver_name": "gurobi",
        "include_objective_constant": True,
        "assign_all_duals": True,
    }


@pytest.mark.parametrize(("crossover", "run_crossover"), [(True, "on"), (False, "off")])
def test_crossover_is_highs_run_crossover(crossover: bool, run_crossover: str) -> None:
    # Act
    arguments = build_optimize_arguments({"crossover": crossover}, default_algorithm=HIPO)

    # Assert
    assert arguments["solver_options"] == {"solver": "hipo", "run_crossover": run_crossover}


@requires_pypsa
@pytest.mark.parametrize(
    "name",
    [
        "linearized_unit_commitment",
        "transmission_losses",
        "compute_infeasibilities",
    ],
)
def test_a_framework_option_defaults_to_what_pypsa_defaults_it_to(name: str) -> None:
    # Arrange
    import inspect

    from pypsa.optimization.optimize import OptimizationAccessor

    pypsa_default = inspect.signature(OptimizationAccessor.__call__).parameters[name].default

    # Act
    declared = Framework.get(FRAMEWORK_NAME).solve_options.get_option(name).default

    # Assert
    assert declared == pypsa_default


@pytest.mark.parametrize(
    ("params", "assigned"),
    [({}, True), ({"assign_all_duals": None}, True), ({"assign_all_duals": False}, False)],
)
def test_assign_all_duals_is_on_unless_a_run_turns_it_off(
    params: dict[str, Any], assigned: bool
) -> None:
    # Act
    arguments = build_optimize_arguments(params, default_algorithm=HIPO)

    # Assert
    assert arguments["assign_all_duals"] is assigned
