"""Steps for sienna_file_write.feature. Source documents are built by
tests/support/sienna_files.py."""

from __future__ import annotations

import json
import os
import shutil
import sys
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np
import pytest
import tz_ps_sienna  # noqa: F401  (registers the framework, as discovery would)
from pytest_bdd import given, parsers, then, when
from tz_ps_models import OBJECTIVE, SeriesIdentity
from tz_ps_ports import NetworkHandover, NetworkWriteError, SolverDependencies, SolveRequest
from tz_ps_runner import SolverRegistry
from tz_ps_sienna_hdf5 import series_file as series_file_module
from tz_ps_testing.fixtures import BuildDurableRunner
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

from tests.steps.sienna_networks import add_thermal_generator, build_thermal_cost
from tests.support.sienna_files import (
    SINGLE_TIME_SERIES,
    SiennaSystem,
    list_schema_errors,
    read_arrays,
    read_c_sys5,
)
from tests.support.sienna_julia import compare_systems
from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_composer import InvalidNetworkValuesError, Network, Project
from tz_ps_composer.dependencies import clear_dependencies

FRAMEWORK = "Sienna"
NETWORK = "written"
PROJECT = "sienna-write"
_DISPATCH = "active_power_dispatch"
_LINEAR_ZERO = {
    "curve_type": "INPUT_OUTPUT",
    "function_data": {"constant_term": 0.0, "function_type": "LINEAR", "proportional_term": 0.0},
}
# Every member the strict schema requires, which the generated models would fill as defaults.
_EDITED = json.dumps(
    {
        "cost_type": "THERMAL",
        "fixed": 0.0,
        "shut_down": 0.0,
        "start_up": 0.0,
        "variable_operation_cost": {
            "power_units": "NATURAL_UNITS",
            "value_curve": {
                "curve_type": "INPUT_OUTPUT",
                "function_data": {
                    "constant_term": 0.0,
                    "function_type": "LINEAR",
                    "proportional_term": 42.0,
                },
            },
            "variable_cost_type": "COST",
            "vom_cost": _LINEAR_ZERO,
        },
    },
    sort_keys=True,
    separators=(",", ":"),
)


class _DispatchSolver:
    """Writes a dispatch for each thermal unit, as the Sienna solver will."""

    framework = FRAMEWORK

    def __init__(self, network: Network) -> None:
        self._units = [unit.name for unit in network.list_components("ThermalStandard")]
        self._timesteps = network.timesteps

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        dispatch = [1.0] * len(self._timesteps)
        return write_solved_handover(
            request.output_handover,
            metadata={OBJECTIVE: 1.0},
            series={
                SeriesIdentity("ThermalStandard", unit, _DISPATCH): dispatch for unit in self._units
            },
        )


@dataclass
class SiennaWriteContext:
    source_directory: Path
    target_directory: Path
    source: SiennaSystem | None = None
    network: Network | None = None
    target: Path | None = None
    error: Exception | None = None
    expected: dict[str, Any] = field(default_factory=dict)

    @property
    def held_network(self) -> Network:
        assert self.network is not None, "no Sienna network has been built"
        return self.network

    @property
    def written_path(self) -> Path:
        assert self.error is None, f"the write failed: {self.error!r}"
        assert self.target is not None, "nothing has been written"
        return self.target

    def read_written(self) -> dict[str, Any]:
        loaded: dict[str, Any] = json.loads(self.written_path.read_text(encoding="utf-8"))
        return loaded

    def import_source(self, system: SiennaSystem) -> Network:
        self.source = system
        path = system.write(self.source_directory)
        self.network = Network.load_network_file(FRAMEWORK, path, name=NETWORK)
        return self.network

    @property
    def held_source(self) -> SiennaSystem:
        assert self.source is not None, "no source document has been built"
        return self.source

    def read_written_series(self) -> dict[_SeriesKey, np.ndarray]:
        """Each written row's values, read from the written HDF5 file by its hash."""
        document = self.read_written()
        name = document["time_series_storage_file"]
        assert name is not None, "the written document names no series file"
        arrays = dict(read_arrays(self.written_path.parent / name))
        return {_key(row): arrays[row["uri"]] for row in document["time_series_associations"]}


_SeriesKey = tuple[int, str, str]


def _key(row: dict[str, Any]) -> _SeriesKey:
    return row["owner_id"], row["name"], row["time_series_type"]


def _read_source_series(system: SiennaSystem) -> dict[_SeriesKey, np.ndarray]:
    return {
        _key(row): system.arrays[row["uri"]] for row in system.document["time_series_associations"]
    }


def _add_forecast(system: SiennaSystem) -> dict[str, Any]:
    return system.add_series(
        system.find_record("PowerLoad", "Bus3"),
        "PowerLoad",
        "forecast_max_active_power",
        np.linspace(0.1, 2.4, 24).reshape(12, 2),
        series_type="Deterministic",
        horizon="PT12H",
        interval="PT12H",
        count=2,
    )


def _add_renewable(system: SiennaSystem, name: str = "wind-1") -> dict[str, Any]:
    wind = {
        "id": system.build_with_new_id(),
        "name": name,
        "available": True,
        "bus": 1,
        "active_power": 0.0,
        "reactive_power": 0.0,
        "rating": 1.0,
        "prime_mover_type": "WT",
        "reactive_power_limits": {"max": 0.0, "min": 0.0},
        "power_factor": 1.0,
        "operation_cost": {
            "cost_type": "RENEWABLE",
            "fixed": 0.0,
            "variable_operation_cost": {
                "power_units": "NATURAL_UNITS",
                "value_curve": {
                    "curve_type": "INPUT_OUTPUT",
                    "function_data": {
                        "constant_term": 0.0,
                        "function_type": "LINEAR",
                        "proportional_term": 0.0,
                    },
                },
                "variable_cost_type": "COST",
                "vom_cost": {
                    "curve_type": "INPUT_OUTPUT",
                    "function_data": {
                        "constant_term": 0.0,
                        "function_type": "LINEAR",
                        "proportional_term": 0.0,
                    },
                },
            },
        },
        "base_power": 100.0,
        "power_units": "COMPONENT_BASE",
    }
    system.list_records("RenewableDispatch").append(wind)
    system.add_series(
        wind,
        "RenewableDispatch",
        "max_active_power",
        np.linspace(0.0, 1.0, 48),
        quantity_kind="active_power",
        unit_system="COMPONENT_BASE",
    )
    return wind


def _add_carried_series(system: SiennaSystem) -> None:
    load = {
        "id": system.build_with_new_id(),
        "name": "standard-1",
        "available": True,
        "bus": 1,
        "base_power": 100.0,
        "power_units": "NATURAL_UNITS",
        "max_constant_active_power": 10.0,
    }
    system.list_records("StandardLoad").append(load)
    values = np.linspace(0.2, 0.8, 96)
    system.add_series(load, "StandardLoad", "max_constant_active_power", values, resolution="PT30M")


def build_round_trip_source() -> SiennaSystem:
    system = read_c_sys5()
    _add_renewable(system)
    _add_forecast(system)
    _add_carried_series(system)
    return system


def _add_carried_associations(system: SiennaSystem) -> None:
    """A dynamic converter, and a plant association naming the thermal unit "Park City"."""
    converter = {"id": system.build_with_new_id(), "rated_voltage": 690.0, "rated_current": 100.0}
    system.list_records("AverageConverter").append(converter)
    plant = {"id": system.build_with_new_id(), "name": "plant-1"}
    system.document["supplemental_attributes"].append(plant)
    unit = system.find_record("ThermalStandard", "Park City")
    association = {"plant_id": plant["id"], "entity_id": unit["id"], "group_index": 1}
    system.document["plant_associations"].append(association)


def _add_area_interchange(system: SiennaSystem) -> None:
    areas = []
    for name in ("north", "south"):
        area = {"id": system.build_with_new_id(), "name": name, "base_power": 100.0}
        area["power_units"] = "NATURAL_UNITS"
        system.list_records("Area").append(area)
        areas.append(area["id"])
    interchange = {
        "id": system.build_with_new_id(),
        "name": "north-south",
        "available": True,
        "active_power": 0.0,
        "from_area": areas[0],
        "to_area": areas[1],
        "flow_limits": {"from_to": 1.0, "to_from": 1.0},
    }
    system.list_records("AreaInterchange").append(interchange)


def build_carried_source() -> SiennaSystem:
    system = read_c_sys5()
    _add_area_interchange(system)
    _add_carried_associations(system)
    _add_forecast(system)
    return system


_CARRIED_TABLES = (
    "supplemental_attributes",
    "supplemental_attribute_associations",
    "plant_associations",
    "combined_cycle_associations",
    "service_associations",
    "ext",
)


def _list_carried_rows(document: dict[str, Any]) -> list[dict[str, Any]]:
    """Every row but a SingleTimeSeries of a modelled component, which the writer rebuilds."""
    modelled = {
        record["id"]
        for component_type, records in document["components"].items()
        if component_type in _MODELLED
        for record in records
    }
    return [
        row
        for row in _list_rows(document)
        if row["time_series_type"] != SINGLE_TIME_SERIES or row["owner_id"] not in modelled
    ]


def _assert_carried_unchanged(context: SiennaWriteContext) -> None:
    source = context.held_source.document
    written = context.read_written()
    carried_types = sorted(set(source["components"]) - _MODELLED)
    assert carried_types, "the source holds no carried component"
    for component_type in carried_types:
        assert _by_id(written["components"][component_type]) == _by_id(
            source["components"][component_type]
        ), component_type
    for table in _CARRIED_TABLES:
        assert written.get(table) == source.get(table), table
    carried_rows = _list_carried_rows(source)
    assert any(row["time_series_type"] == "Deterministic" for row in carried_rows), carried_rows
    assert _list_carried_rows(written) == carried_rows


def _assert_forecasts_unchanged(context: SiennaWriteContext) -> None:
    original = _read_source_series(context.held_source)
    written = context.read_written_series()
    forecasts = [key for key in original if key[2] == "Deterministic"]
    assert forecasts, "the source holds no forecast"
    for key in forecasts:
        assert written[key].tobytes() == original[key].tobytes(), key


_MODELLED = frozenset(
    {
        "ACBus",
        "Arc",
        "Line",
        "TwoWindingTransformer",
        "TransformerCircuit",
        "Area",
        "LoadZone",
        "PowerLoad",
        "ThermalStandard",
        "RenewableDispatch",
        "RenewableNonDispatch",
        "HydroDispatch",
        "EnergyReservoirStorage",
    }
)


def _as_instant(row: dict[str, Any]) -> dict[str, Any]:
    stamp = datetime.fromisoformat(row["initial_timestamp"])
    return {**row, "initial_timestamp": stamp}


def _list_rows(document: dict[str, Any]) -> list[dict[str, Any]]:
    return sorted(
        (_as_instant(row) for row in document["time_series_associations"]),
        key=lambda row: row["association_id"],
    )


@pytest.fixture
def sienna_write_context(tmp_path: Path) -> Iterator[SiennaWriteContext]:
    target = tmp_path / "written"
    target.mkdir()
    yield SiennaWriteContext(tmp_path / "source", target)
    # A directory a scenario made unwritable must be writable again, or tmp_path is not removed.
    for path in target.rglob("*"):
        path.chmod(0o700 if path.is_dir() else 0o600)


def _snapshot(directory: Path) -> dict[str, bytes | None]:
    return {
        str(path.relative_to(directory)): None if path.is_dir() else path.read_bytes()
        for path in sorted(directory.rglob("*"))
    }


_TARGETS = {
    "is a directory": "directory",
    "is an existing read-only file": "read-only",
    "is in a directory the process cannot write to": "locked",
    "ends in .H5, the name of its own series file": "series-name",
}


def _prepare_target(directory: Path, target: str) -> Path:
    if target == "series-name":
        return directory / "system.H5"
    if target == "directory":
        path = directory / "system.json"
        path.mkdir()
    elif target == "read-only":
        path = directory / "system.json"
        path.write_text("held", encoding="utf-8")
        path.chmod(0o444)
    else:
        if sys.platform == "win32":
            pytest.skip("Windows ignores a directory's read-only attribute, so none refuses a file")
        locked = directory / "locked"
        locked.mkdir()
        locked.chmod(0o555)
        path = locked / "system.json"
    return path


def _write(context: SiennaWriteContext, target: Path) -> None:
    context.target = target
    try:
        context.held_network.write_network_file(target)
    except Exception as error:
        context.error = error


@given("a Sienna network imported from a document, with one load's demand series patched")
def _(sienna_write_context: SiennaWriteContext) -> None:
    system = read_c_sys5()
    _add_forecast(system)
    network = sienna_write_context.import_source(system)
    patched = tuple(float(step) / 10 for step in range(len(network.timesteps)))
    handle = network.get_component_handle("PowerLoad", "Bus2")
    handle.set(**{"series[name=max_active_power]": patched})
    load = system.find_record("PowerLoad", "Bus2")
    sienna_write_context.expected["patched"] = (load["id"], patched)


@given("a Sienna network imported from a document")
def _(sienna_write_context: SiennaWriteContext) -> None:
    sienna_write_context.import_source(build_round_trip_source())


@given("a Sienna network imported from a document with no series")
def _(sienna_write_context: SiennaWriteContext) -> None:
    system = read_c_sys5()
    system.document["time_series_associations"] = []
    system.document["time_series_storage_file"] = None
    system.arrays.clear()
    sienna_write_context.import_source(system)


@given(
    'a Sienna network named "built-here", built in Composer with two ACBus, one Arc, one Line '
    "and one ThermalStandard, saved"
)
def _(sienna_write_context: SiennaWriteContext) -> None:
    network = _build_in_composer("built-here")
    _save(network, "built in Composer")
    sienna_write_context.network = network


@given("a Sienna network built in Composer whose time axis has snapshots at 00:00, 01:00 and 03:00")
def _(sienna_write_context: SiennaWriteContext) -> None:
    network = _build_in_composer(NETWORK)
    snapshots = ("2030-01-01T00:00:00", "2030-01-01T01:00:00", "2030-01-01T03:00:00")
    network.set_time_axis(snapshots, resolution="PT1H")
    sienna_write_context.network = network


def _build_in_composer(name: str) -> Network:
    network = Network(name, FRAMEWORK)
    network.add_component("ACBus", "north", number=1, available=True)
    network.add_component("ACBus", "south", number=2, available=True)
    network.add_component("Arc", "north-south", from_id="north", to_id="south")
    network.add_component(
        "Line",
        "l1",
        available=True,
        arc="north-south",
        active_power_flow=0.0,
        reactive_power_flow=0.0,
        r=0.01,
        x=0.1,
        base_power=100.0,
        power_units="NATURAL_UNITS",
        rating=500.0,
        angle_limits_min=-0.7,
        angle_limits_max=0.7,
    )
    add_thermal_generator(network, "gas-1", status="ONLINE", operation_cost=build_thermal_cost(20))
    return network


def _set_highest_id(system: SiennaSystem, highest: int, name: str = "gas-40") -> None:
    record = system.list_records("ThermalStandard")[0]
    record["id"] = highest
    record["name"] = name


def _add_thermal(network: Network, name: str) -> int:
    network.add_component(
        "ThermalStandard",
        name,
        bus="nodeA",
        available=True,
        status="ONLINE",
        active_power=1.0,
        reactive_power=0.0,
        rating=2.0,
        active_power_limits_min=0.0,
        active_power_limits_max=2.0,
        operation_cost=build_thermal_cost(30),
        base_power=100.0,
        power_units="COMPONENT_BASE",
    )
    found = network.find_component("ThermalStandard", name)
    assert found is not None
    given = found.metadata["id"]
    assert isinstance(given, int)
    return given


def _save(network: Network, title: str) -> None:
    if not Project.build_default_factory().has_project(PROJECT):
        Project.create(PROJECT)
    network.project_name = PROJECT
    network.save(title=title)


def _reload() -> Network:
    clear_dependencies()
    return Project.get(PROJECT).get_network(NETWORK)


def _written_ids(document: dict[str, Any]) -> dict[tuple[str, str], int]:
    return {
        (component_type, str(record.get("name", record["id"]))): record["id"]
        for component_type, records in document["components"].items()
        for record in records
    }


@given(
    "a Sienna network imported from a document whose highest Sienna id is 40, with one "
    "ThermalStandard added in Composer"
)
def _(sienna_write_context: SiennaWriteContext) -> None:
    system = read_c_sys5()
    _set_highest_id(system, 40)
    network = sienna_write_context.import_source(system)
    sienna_write_context.expected["added"] = _add_thermal(network, "gas-new")


@given(
    "a Sienna network imported from a document whose highest modelled id is 40 and whose "
    "highest carried id is 55, with one ThermalStandard added in Composer"
)
def _(sienna_write_context: SiennaWriteContext) -> None:
    system = read_c_sys5()
    _set_highest_id(system, 40)
    system.list_records("ThermalMultiStart").append(
        {"id": 55, "name": "multi-1", "available": True, "bus": 1}
    )
    network = sienna_write_context.import_source(system)
    sienna_write_context.expected["added"] = _add_thermal(network, "gas-new")


@given(
    "a Sienna network imported from a document whose highest Sienna id is 40, held by a "
    'ThermalStandard "gas-40" that no carried data references, saved'
)
def _(sienna_write_context: SiennaWriteContext) -> None:
    system = read_c_sys5()
    _set_highest_id(system, 40)
    _save(sienna_write_context.import_source(system), "import")


@given(
    "a Sienna network imported from a document whose highest Sienna id is 40, with a "
    'ThermalStandard "gas-new" added in Composer and saved'
)
def _(sienna_write_context: SiennaWriteContext) -> None:
    system = read_c_sys5()
    _set_highest_id(system, 40)
    network = sienna_write_context.import_source(system)
    _add_thermal(network, "gas-new")
    _save(network, "add gas-new")


@when(
    'the modeller deletes "gas-40" and saves, stops Composer and starts it again, adds a '
    'ThermalStandard "gas-new" and saves, and writes the latest version'
)
def _(sienna_write_context: SiennaWriteContext) -> None:
    network = sienna_write_context.held_network
    network.remove_component("ThermalStandard", "gas-40")
    _save(network, "delete gas-40")
    network = _reload()
    sienna_write_context.expected["added"] = _add_thermal(network, "gas-new")
    _save(network, "add gas-new")
    sienna_write_context.network = network.load_current_network()
    _write(sienna_write_context, sienna_write_context.target_directory / "system.json")


@when("the modeller writes that version to two paths, one after the other")
def _(sienna_write_context: SiennaWriteContext) -> None:
    first = sienna_write_context.target_directory / "first" / "system.json"
    second = sienna_write_context.target_directory / "second" / "system.json"
    for target in (first, second):
        target.parent.mkdir()
        _write(sienna_write_context, target)
    sienna_write_context.expected["paths"] = (first, second)


@given("a Sienna network whose validate() reports a line referencing a missing bus")
def _(sienna_write_context: SiennaWriteContext) -> None:
    network = sienna_write_context.import_source(read_c_sys5())
    line = network.list_components("Line")[0]
    network.update_component("Line", line.name, set={"arc": "arc-999"})
    sienna_write_context.expected["problem"] = f"Line.{line.name}.arc"


@given("a Sienna network imported from a document with series")
def _(sienna_write_context: SiennaWriteContext) -> None:
    sienna_write_context.import_source(read_c_sys5())


@given(
    "a Sienna network imported from a document with series, and a writable file at the target "
    "path that holds other content"
)
def _(sienna_write_context: SiennaWriteContext) -> None:
    sienna_write_context.import_source(read_c_sys5())
    (sienna_write_context.target_directory / "system.json").write_text("other", encoding="utf-8")
    (sienna_write_context.target_directory / "system.h5").write_text("other", encoding="utf-8")


@given("a Sienna network imported from a document with series, and an empty target directory")
def _(sienna_write_context: SiennaWriteContext) -> None:
    sienna_write_context.import_source(read_c_sys5())
    assert list(sienna_write_context.target_directory.iterdir()) == []


@when(parsers.parse("the modeller writes it to a path that {target}"))
def _(sienna_write_context: SiennaWriteContext, target: str) -> None:
    directory = sienna_write_context.target_directory
    path = _prepare_target(directory, _TARGETS[target])
    sienna_write_context.expected["before"] = _snapshot(directory)
    _write(sienna_write_context, path)


@when("the modeller writes the network to that path")
def _(sienna_write_context: SiennaWriteContext) -> None:
    _write(sienna_write_context, sienna_write_context.target_directory / "system.json")


@when("the modeller writes it into that directory and the HDF5 write fails part-way")
def _(sienna_write_context: SiennaWriteContext, monkeypatch: pytest.MonkeyPatch) -> None:
    held = series_file_module._write_pool

    def write_then_fail(*arguments: Any) -> None:
        held(*arguments)
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(series_file_module, "_write_pool", write_then_fail)
    _write(sienna_write_context, sienna_write_context.target_directory / "system.json")


@given(
    "a Sienna network imported from a document holding carried components, associations and "
    "Deterministic forecasts"
)
def _(sienna_write_context: SiennaWriteContext) -> None:
    sienna_write_context.import_source(build_carried_source())


@given(
    "a Sienna network imported from a document with a name, a description, a frequency of 50 "
    "Hz, forecasts and carried associations, saved"
)
def _(sienna_write_context: SiennaWriteContext) -> None:
    system = build_carried_source()
    system.document |= {"name": "c-sys5", "description": "five buses", "frequency": 50.0}
    _save(sienna_write_context.import_source(system), "import")


@given(
    "a Sienna network imported from a document holding forecasts and carried associations, "
    "saved and solved"
)
def _(sienna_write_context: SiennaWriteContext, build_durable_runner: BuildDurableRunner) -> None:
    system = read_c_sys5()
    _add_carried_associations(system)
    _add_forecast(system)
    network = sienna_write_context.import_source(system)
    _save(network, "import")
    solvers = SolverRegistry(SolverDependencies(InMemoryObjectStore()))
    solver = _DispatchSolver(network)
    solvers.add_solver(solver)
    runner = build_durable_runner(solvers)
    run = network.solve(runner=runner)
    runner.build_attempt_completion(run.run_id).future.result(timeout=TIMEOUT_SECONDS)
    output = runner.runs.get(run.run_id).output_version_id
    assert output is not None
    solved = Project.get(PROJECT).get_network(NETWORK, version_id=output)
    unit = solved.find_component("ThermalStandard", "Park City")
    assert unit is not None and unit.find_value(_DISPATCH) is not None, "the solve wrote nothing"
    sienna_write_context.expected["solved"] = output


@given(
    'a Sienna network imported from a document with a renewable "wind-1" that has a series, saved'
)
def _(sienna_write_context: SiennaWriteContext) -> None:
    system = read_c_sys5()
    _add_renewable(system)
    _save(sienna_write_context.import_source(system), "import")


@given(
    "a Sienna network imported from a document whose renewable series has its units system and "
    "quantity kind"
)
def _(sienna_write_context: SiennaWriteContext) -> None:
    system = read_c_sys5()
    _add_renewable(system)
    sienna_write_context.import_source(system)


@given(
    "a Sienna network imported from a document whose series start on 2030-01-01 at hourly "
    "resolution, saved"
)
def _(sienna_write_context: SiennaWriteContext) -> None:
    system = read_c_sys5()
    for row in system.list_rows():
        row["initial_timestamp"] = "2030-01-01T00:00:00.000Z"
    _save(sienna_write_context.import_source(system), "import")


@given(
    "a Composer with the Sienna packages installed, no Sienna solver runtime provisioned and no "
    "julia on PATH"
)
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    held = os.environ.get("PATH", "").split(os.pathsep)
    kept = [entry for entry in held if shutil.which("julia", path=entry) is None]
    monkeypatch.setenv("PATH", os.pathsep.join(kept))
    assert shutil.which("julia") is None


@given(
    "a Sienna network imported from a document at an older schema version that the pinned "
    "Sienna models accept"
)
def _(sienna_write_context: SiennaWriteContext) -> None:
    system = read_c_sys5()
    assert system.document["schema_version"] == "0.2.0"
    sienna_write_context.import_source(system)


@when(
    "the modeller edits a generator's cost and saves, stops Composer, starts it again and "
    "writes the network"
)
def _(sienna_write_context: SiennaWriteContext) -> None:
    network = sienna_write_context.held_network
    network.update_component("ThermalStandard", "Park City", set={"operation_cost": _EDITED})
    _save(network, "edit the cost")
    sienna_write_context.network = _reload()
    _write(sienna_write_context, sienna_write_context.target_directory / "system.json")


@when("the modeller stops Composer, starts it again and writes the solved version")
def _(sienna_write_context: SiennaWriteContext) -> None:
    clear_dependencies()
    solved = sienna_write_context.expected["solved"]
    sienna_write_context.network = Project.get(PROJECT).get_network(NETWORK, version_id=solved)
    _write(sienna_write_context, sienna_write_context.target_directory / "system.json")


@when(
    'the modeller renames it to "wind-north", adds a ThermalStandard "gas-9" with a series, '
    "saves and writes"
)
def _(sienna_write_context: SiennaWriteContext) -> None:
    network = sienna_write_context.held_network
    network.update_component_name("RenewableDispatch", "wind-1", "wind-north")
    sienna_write_context.expected["added"] = _add_thermal(network, "gas-9")
    handle = network.get_component_handle("ThermalStandard", "gas-9")
    handle.set(**{"series[name=max_active_power]": [0.5] * len(network.timesteps)})
    _save(network, "rename and add")
    _write(sienna_write_context, sienna_write_context.target_directory / "system.json")


@when(
    "the modeller sets the time axis to start on 2030-02-01 with the same resolution and "
    "length, saves, writes and imports the written file"
)
def _(sienna_write_context: SiennaWriteContext) -> None:
    network = sienna_write_context.held_network
    start = datetime(2030, 2, 1)
    snapshots = [(start + timedelta(hours=step)).isoformat() for step in range(48)]
    network.set_time_axis(snapshots, resolution="PT1H")
    _save(network, "move the time axis")
    _write(sienna_write_context, sienna_write_context.target_directory / "system.json")
    reread = Network.load_network_file(FRAMEWORK, sienna_write_context.written_path, name=NETWORK)
    sienna_write_context.expected["reread"] = reread


@when(
    "the modeller imports c_sys5, sets a generator's variable cost, validates, saves and writes "
    "the network"
)
def _(sienna_write_context: SiennaWriteContext) -> None:
    network = sienna_write_context.import_source(read_c_sys5())
    network.update_component("ThermalStandard", "Park City", set={"operation_cost": _EDITED})
    network.validate()
    _save(network, "edit the cost")
    _write(sienna_write_context, sienna_write_context.target_directory / "system.json")


@when("the modeller writes it")
def _(sienna_write_context: SiennaWriteContext) -> None:
    _write(sienna_write_context, sienna_write_context.target_directory / "system.json")


@then("the written document's series file entry is null")
def _(sienna_write_context: SiennaWriteContext) -> None:
    written = sienna_write_context.read_written()
    assert "time_series_storage_file" in written, written.keys()
    assert written["time_series_storage_file"] is None


@then(parsers.parse('the written document\'s name is "{name}"'))
def _(sienna_write_context: SiennaWriteContext, name: str) -> None:
    assert sienna_write_context.read_written()["name"] == name


@then("the written document's frequency is null")
def _(sienna_write_context: SiennaWriteContext) -> None:
    written = sienna_write_context.read_written()
    assert written.get("frequency") is None, written.get("frequency")


@then(parsers.parse("the added component has Sienna id {sienna_id:d} in the written document"))
def _(sienna_write_context: SiennaWriteContext, sienna_id: int) -> None:
    written = _written_ids(sienna_write_context.read_written())
    assert written[("ThermalStandard", "gas-new")] == sienna_id, written


@then("every imported component keeps its original id")
def _(sienna_write_context: SiennaWriteContext) -> None:
    assert sienna_write_context.source is not None
    original = _written_ids(sienna_write_context.source.document)
    written = _written_ids(sienna_write_context.read_written())
    assert {key: written.get(key) for key in original} == original


@then('"gas-new" has Sienna id 41 from the time it is added, and in the written document')
def _(sienna_write_context: SiennaWriteContext) -> None:
    assert sienna_write_context.expected["added"] == 41
    written = _written_ids(sienna_write_context.read_written())
    assert written[("ThermalStandard", "gas-new")] == 41, written


@then(parsers.parse("no component in the written document has Sienna id {sienna_id:d}"))
def _(sienna_write_context: SiennaWriteContext, sienna_id: int) -> None:
    written = _written_ids(sienna_write_context.read_written())
    assert sienna_id not in written.values(), written


@then("both written documents give every component the same Sienna id")
def _(sienna_write_context: SiennaWriteContext) -> None:
    first, second = (
        _written_ids(json.loads(path.read_text(encoding="utf-8")))
        for path in sienna_write_context.expected["paths"]
    )
    assert first == second
    sienna_write_context.expected["written"] = first


@then('"gas-new" has Sienna id 41 in both')
def _(sienna_write_context: SiennaWriteContext) -> None:
    assert sienna_write_context.expected["written"][("ThermalStandard", "gas-new")] == 41


@then("the written document validates against the pinned schema")
def _(sienna_write_context: SiennaWriteContext) -> None:
    written = sienna_write_context.read_written()
    assert written["schema_version"] == "0.2.0"
    assert list_schema_errors(written) == []


@then("PowerSystems.jl reads it with no error")
def _(sienna_write_context: SiennaWriteContext) -> None:
    source = sienna_write_context.source_directory / "system.json"
    differences = compare_systems(source, sienna_write_context.written_path)
    sienna_write_context.expected["differences"] = differences


@then("every component, attribute, units attribute, Sienna id and series equals the original")
def _(sienna_write_context: SiennaWriteContext) -> None:
    source = sienna_write_context.held_source.document
    written = sienna_write_context.read_written()
    _assert_records_equal(written["components"], source["components"])
    _assert_records_equal({"rows": _list_rows(written)}, {"rows": _list_rows(source)})
    assert (
        sienna_write_context.read_written_series().keys()
        == _read_source_series(sienna_write_context.held_source).keys()
    )
    differences = sienna_write_context.expected["differences"]
    assert differences == [], differences


def _by_id(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """A document's order within a type carries no meaning, and Composer keeps none."""
    return sorted(records, key=lambda record: int(record.get("id", 0)))


def _assert_records_equal(
    written: dict[str, list[dict[str, Any]]], source: dict[str, list[dict[str, Any]]]
) -> None:
    assert written.keys() == source.keys(), (sorted(written), sorted(source))
    for group, records in source.items():
        assert len(written[group]) == len(records), group
        for held, expected in zip(_by_id(written[group]), _by_id(records), strict=True):
            assert held == expected, (group, held, expected)


@then("the written HDF5 file holds the patched series for that load")
def _(sienna_write_context: SiennaWriteContext) -> None:
    owner, patched = sienna_write_context.expected["patched"]
    written = sienna_write_context.read_written_series()
    assert tuple(written[owner, "max_active_power", SINGLE_TIME_SERIES].tolist()) == patched


@then("every other series and forecast in it equals the original")
def _(sienna_write_context: SiennaWriteContext) -> None:
    owner, _ = sienna_write_context.expected["patched"]
    original = _read_source_series(sienna_write_context.held_source)
    written = sienna_write_context.read_written_series()
    others = sorted(
        key for key in original if key != (owner, "max_active_power", SINGLE_TIME_SERIES)
    )
    assert any(key[2] == "Deterministic" for key in others), others
    assert sorted(written) == sorted(original)
    for key in others:
        assert written[key].dtype == original[key].dtype, key
        assert written[key].tobytes() == original[key].tobytes(), key


@then("the write is refused and names the problem")
def _(sienna_write_context: SiennaWriteContext) -> None:
    error = sienna_write_context.error
    assert isinstance(error, InvalidNetworkValuesError), repr(error)
    assert sienna_write_context.expected["problem"] in [p.location for p in error.problems]


@then(parsers.parse('the write is refused with reason "{slug}"'))
def _(sienna_write_context: SiennaWriteContext, slug: str) -> None:
    error = sienna_write_context.error
    assert isinstance(error, NetworkWriteError), repr(error)
    assert error.slug == slug, error
    assert error.path == sienna_write_context.target, error


@then("the refusal names the gap between 01:00 and 03:00")
def _(sienna_write_context: SiennaWriteContext) -> None:
    detail = str(sienna_write_context.error)
    assert "2030-01-01T01:00:00 to 2030-01-01T03:00:00" in detail, detail


@then("the write is refused and names the path")
def _(sienna_write_context: SiennaWriteContext) -> None:
    error = sienna_write_context.error
    assert isinstance(error, NetworkWriteError), repr(error)
    assert error.path == sienna_write_context.target, error
    assert str(sienna_write_context.target) in str(error), error


@then("no document and no HDF5 file is written")
def _(sienna_write_context: SiennaWriteContext) -> None:
    after = _snapshot(sienna_write_context.target_directory)
    assert after == sienna_write_context.expected["before"], after


@then("the file at the path holds the written document")
def _(sienna_write_context: SiennaWriteContext) -> None:
    written = sienna_write_context.read_written()
    source = sienna_write_context.held_source.document
    _assert_records_equal(written["components"], source["components"])


@then("the HDF5 file beside it holds the network's series")
def _(sienna_write_context: SiennaWriteContext) -> None:
    assert sienna_write_context.read_written()["time_series_storage_file"] == "system.h5"
    written = sienna_write_context.read_written_series()
    original = _read_source_series(sienna_write_context.held_source)
    assert written.keys() == original.keys()
    for key, values in original.items():
        assert written[key].tobytes() == values.tobytes(), key


@then("the write is refused")
def _(sienna_write_context: SiennaWriteContext) -> None:
    error = sienna_write_context.error
    assert isinstance(error, NetworkWriteError), repr(error)
    assert "No space left on device" in str(error), error


@then("the target directory is still empty")
def _(sienna_write_context: SiennaWriteContext) -> None:
    held = list(sienna_write_context.target_directory.iterdir())
    assert held == [], held


@then("the carried data appears in the written document exactly as it was imported")
def _(sienna_write_context: SiennaWriteContext) -> None:
    _assert_carried_unchanged(sienna_write_context)


@then("the forecasts' values in the written HDF5 file equal the original's")
def _(sienna_write_context: SiennaWriteContext) -> None:
    _assert_forecasts_unchanged(sienna_write_context)


@then("its references to kept component ids still resolve")
def _(sienna_write_context: SiennaWriteContext) -> None:
    written = sienna_write_context.read_written()
    ids = set(_written_ids(written).values())
    (interchange,) = written["components"]["AreaInterchange"]
    named = [interchange["from_area"], interchange["to_area"]]
    named += [row["entity_id"] for row in written["plant_associations"]]
    assert set(named) <= ids, (named, sorted(ids))


@then("the written document and HDF5 file hold the carried data and forecasts exactly as imported")
def _(sienna_write_context: SiennaWriteContext) -> None:
    _assert_carried_unchanged(sienna_write_context)
    _assert_forecasts_unchanged(sienna_write_context)


@then("the written document's name, description and frequency equal the original's")
def _(sienna_write_context: SiennaWriteContext) -> None:
    written = sienna_write_context.read_written()
    source = sienna_write_context.held_source.document
    fields = ("name", "description", "frequency")
    assert [written.get(f) for f in fields] == [source[f] for f in fields]
    assert source["frequency"] == 50.0


@then("the generator's cost in the written document is the edited value")
def _(sienna_write_context: SiennaWriteContext) -> None:
    written = sienna_write_context.read_written()
    unit = next(r for r in written["components"]["ThermalStandard"] if r["name"] == "Park City")
    assert unit["operation_cost"] == json.loads(_EDITED), unit["operation_cost"]


@then("the written document holds no output attribute")
def _(sienna_write_context: SiennaWriteContext) -> None:
    written = sienna_write_context.read_written()
    held = {
        attribute for records in written["components"].values() for r in records for attribute in r
    }
    assert _DISPATCH not in held
    assert all(row["name"] != _DISPATCH for row in written["time_series_associations"])


@then('the written rows for the renewable name "wind-north" and its original Sienna id')
def _(sienna_write_context: SiennaWriteContext) -> None:
    original = sienna_write_context.held_source.find_record("RenewableDispatch", "wind-1")["id"]
    written = sienna_write_context.read_written()
    (record,) = written["components"]["RenewableDispatch"]
    assert (record["id"], record["name"]) == (original, "wind-north")
    owners = {(row["owner_type"], row["owner_id"]) for row in written["time_series_associations"]}
    assert ("RenewableDispatch", original) in owners, owners


@then('the written rows for "gas-9" name its freshly allocated Sienna id')
def _(sienna_write_context: SiennaWriteContext) -> None:
    given = sienna_write_context.expected["added"]
    written = sienna_write_context.read_written()
    assert _written_ids(written)[("ThermalStandard", "gas-9")] == given
    assert given > max(_written_ids(sienna_write_context.held_source.document).values())
    rows = [row for row in written["time_series_associations"] if row["owner_id"] == given]
    assert [(row["owner_type"], row["name"]) for row in rows] == [
        ("ThermalStandard", "max_active_power")
    ], rows


@then("the written association row equals the original, units system and quantity kind included")
def _(sienna_write_context: SiennaWriteContext) -> None:
    source = sienna_write_context.held_source
    wind = source.find_record("RenewableDispatch", "wind-1")["id"]
    (original,) = [r for r in source.list_rows() if r["owner_id"] == wind]
    written = sienna_write_context.read_written()
    (row,) = [r for r in written["time_series_associations"] if r["owner_id"] == wind]
    assert (row["unit_system"], row["quantity_kind"]) == ("COMPONENT_BASE", "active_power")
    assert _as_instant(row) == _as_instant(original), (row, original)


@then("the written HDF5 values equal the original's")
def _(sienna_write_context: SiennaWriteContext) -> None:
    original = _read_source_series(sienna_write_context.held_source)
    written = sienna_write_context.read_written_series()
    assert written.keys() == original.keys()
    for key, values in original.items():
        assert written[key].tobytes() == values.tobytes(), key


@then(
    "every series' association row states 2030-02-01 as its initial timestamp and hourly resolution"
)
def _(sienna_write_context: SiennaWriteContext) -> None:
    rows = sienna_write_context.read_written()["time_series_associations"]
    assert rows
    for row in rows:
        stamp = datetime.fromisoformat(row["initial_timestamp"]).replace(tzinfo=None)
        assert (stamp, row["resolution"]) == (datetime(2030, 2, 1), "PT1H"), row
    reread: Network = sienna_write_context.expected["reread"]
    assert reread.timesteps[0] == "2030-02-01T00:00:00", reread.timesteps[:2]


@then("every series' values equal the original's, in the same order")
def _(sienna_write_context: SiennaWriteContext) -> None:
    original = _read_source_series(sienna_write_context.held_source)
    written = sienna_write_context.read_written_series()
    assert written.keys() == original.keys()
    for key, values in original.items():
        assert written[key].tolist() == values.tolist(), key


@then("the import, the save and the write succeed")
def _(sienna_write_context: SiennaWriteContext) -> None:
    assert sienna_write_context.written_path.is_file()
    assert sienna_write_context.held_network.version is not None


@then("the held network validates without a problem")
def _(sienna_write_context: SiennaWriteContext) -> None:
    sienna_write_context.held_network.validate()


@then("the written document validates against the pinned schema and holds the edited cost")
def _(sienna_write_context: SiennaWriteContext) -> None:
    written = sienna_write_context.read_written()
    assert list_schema_errors(written) == []
    unit = next(r for r in written["components"]["ThermalStandard"] if r["name"] == "Park City")
    assert unit["operation_cost"] == json.loads(_EDITED), unit["operation_cost"]


@then("the written document states the schema version it was imported at")
def _(sienna_write_context: SiennaWriteContext) -> None:
    written = sienna_write_context.read_written()
    assert written["schema_version"] == sienna_write_context.held_source.document["schema_version"]


@then("it validates against that schema version")
def _(sienna_write_context: SiennaWriteContext) -> None:
    assert list_schema_errors(sienna_write_context.read_written()) == []


@then("no file is written")
def _(sienna_write_context: SiennaWriteContext) -> None:
    held = list(sienna_write_context.target_directory.iterdir())
    assert held == [], held


@then("no HDF5 file is written")
def _(sienna_write_context: SiennaWriteContext) -> None:
    held = sorted(path.name for path in sienna_write_context.target_directory.iterdir())
    assert held == [sienna_write_context.written_path.name], held
