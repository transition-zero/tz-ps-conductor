"""Steps for sienna_file_import.feature. Documents are built by tests/support/sienna_files.py."""

from __future__ import annotations

import io
import json
import logging
import re
import time
from collections import Counter
from collections.abc import Callable, Iterator
from contextlib import ExitStack
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, NamedTuple

import h5py
import numpy as np
import pytest
from fastapi.testclient import TestClient
from httpx import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_models.framework import Framework
from tz_ps_ports import NetworkLoadError

from tests.steps.api_client import build_client, create_project, get
from tests.support.sienna_files import (
    SINGLE,
    SINGLE_TIME_SERIES,
    SiennaSystem,
    read_c_sys5,
    write_series_file,
)
from tz_ps_composer import Network, Project
from tz_ps_composer.dependencies import (
    ENV_VAR,
    clear_dependencies,
    get_import_staging_space,
    get_import_store,
)

PYPSA_FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
_POLL_TIMEOUT_SECONDS = 120.0
FRAMEWORK = "Sienna"
NETWORK = "c-sys5"
PROJECT = "sienna-import"
CARRIED_JSON = "sienna/carried.json"
CARRIED_H5 = "sienna/carried.h5"
MODELLED = (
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
)
SERIES_INFO_FIELDS = (
    "association_id",
    "units",
    "quantity_kind",
    "unit_system",
    "time_reference",
    "component_field",
    "application_data",
)
_NAMES_BY_ID = {"Arc": "arc-{}", "TransformerCircuit": "transformer-circuit-{}"}
_LINK_NAMES = {
    "an external link to another HDF5 file": "linked",
    "a virtual dataset mapped from another HDF5 file": "mapped",
}


class Refusal(NamedTuple):
    reason: str
    detail: str


@dataclass
class SiennaImportContext:
    """One import, made in Python or over HTTP. Over HTTP, ``response`` is the last answer
    and ``network`` is read back once the import succeeds."""

    directory: Path
    stack: ExitStack
    system: SiennaSystem | None = None
    path: Path | None = None
    network: Network | None = None
    error: Exception | None = None
    expected: dict[str, Any] = field(default_factory=dict)
    config: dict[str, Any] = field(default_factory=dict)
    client: TestClient | None = None
    response: Response | None = None

    @property
    def held_system(self) -> SiennaSystem:
        assert self.system is not None, "no Sienna document has been built"
        return self.system

    @property
    def imported(self) -> Network:
        assert self.error is None, f"the import failed: {self.error!r}"
        if self.response is not None:
            assert self.response.json()["status"] == "succeeded", self.response.json()
            return Project.get(PROJECT).get_network(NETWORK)
        assert self.network is not None, "nothing has been imported"
        return self.network

    @property
    def refusal(self) -> Refusal:
        if self.response is not None:
            body = self.response.json()
            assert body["status"] == "failed", body
            assert body["failure_reason"] == "network-file-unreadable", body
            return Refusal(body["load_failure_reason"], body["error"])
        assert self.network is None, "the import succeeded"
        assert isinstance(self.error, NetworkLoadError), repr(self.error)
        return Refusal(self.error.reason.value, self.error.detail or "")

    @property
    def held_client(self) -> TestClient:
        assert self.client is not None, "no API has been started"
        return self.client

    def write(self, system: SiennaSystem) -> None:
        self.system = system
        self.path = system.write(self.directory)


@pytest.fixture
def sienna_import_context(tmp_path: Path) -> Iterator[SiennaImportContext]:
    with ExitStack() as stack:
        yield SiennaImportContext(tmp_path / "upload", stack)


def _capture(context: SiennaImportContext, action: Callable[[], Network]) -> None:
    try:
        context.network = action()
    except Exception as error:
        context.error = error


def _name(component_type: str, record: dict[str, Any]) -> str:
    if component_type in _NAMES_BY_ID:
        return _NAMES_BY_ID[component_type].format(record["id"])
    name: str = record["name"]
    return name


def _list_modelled(system: SiennaSystem) -> list[tuple[str, dict[str, Any]]]:
    return [
        (component_type, record)
        for component_type, records in system.document["components"].items()
        if component_type in MODELLED
        for record in records
    ]


def _expect_attributes(
    component_type: str, record: dict[str, Any], names: dict[int, str]
) -> dict[str, Any]:
    declared = Framework.get(FRAMEWORK).get_component_type(component_type)
    expected: dict[str, Any] = {}
    for attribute, value in record.items():
        if attribute == "name" or value is None:
            continue
        if attribute == "operation_cost":
            expected[attribute] = json.dumps(value, sort_keys=True, separators=(",", ":"))
        elif isinstance(value, dict):
            expected |= {f"{attribute}_{field}": held for field, held in value.items()}
        elif declared.find_reference(attribute) is not None:
            expected[attribute] = names[value]
        else:
            expected[attribute] = value
    return expected


def _find_component(network: Network, component_type: str, record: dict[str, Any]) -> Any:
    found = network.find_component(component_type, _name(component_type, record))
    assert found is not None, (component_type, record)
    return found


def _list_modelled_rows(system: SiennaSystem) -> list[tuple[str, dict[str, Any], dict[str, Any]]]:
    owners = {record["id"]: (t, record) for t, record in _list_modelled(system)}
    return [
        (*owners[row["owner_id"]], row)
        for row in system.list_rows(SINGLE_TIME_SERIES)
        if row["owner_id"] in owners
    ]


def _expect_time_axis(rows: list[dict[str, Any]]) -> tuple[tuple[str, ...], str]:
    (axis,) = {(row["initial_timestamp"], row["resolution"], row["length"]) for row in rows}
    assert axis[1] == "PT1H", axis
    start = datetime.fromisoformat(axis[0]).replace(tzinfo=None)
    return tuple((start + timedelta(hours=step)).isoformat() for step in range(axis[2])), "PT1H"


def _read_carried(network: Network) -> dict[str, Any]:
    loaded: dict[str, Any] = json.loads(network.model.attachments[CARRIED_JSON])
    return loaded


def _read_carried_array(network: Network, digest: str) -> np.ndarray:
    with h5py.File(io.BytesIO(network.model.attachments[CARRIED_H5]), "r") as file:
        values: np.ndarray = file[f"{SINGLE}/arr_{digest}"][()]
    return values


def _set_load_series(system: SiennaSystem, length: int) -> None:
    """Replaces each load's hourly series with one ``length`` steps long."""
    rows = system.list_rows()
    loads = {record["id"]: record for record in system.list_records("PowerLoad")}
    system.document["time_series_associations"] = []
    system.arrays.clear()
    for row in rows:
        system.add_series(
            loads[row["owner_id"]], "PowerLoad", row["name"], np.linspace(0.5, 1.0, length)
        )


def _add_wind(system: SiennaSystem, length: int, resolution: str) -> None:
    wind = {
        "id": system.build_with_new_id(),
        "name": "wind",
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
            },
        },
        "base_power": 100.0,
        "power_units": "COMPONENT_BASE",
    }
    system.list_records("RenewableDispatch").append(wind)
    values = np.linspace(0.0, 1.0, length)
    system.add_series(wind, "RenewableDispatch", "max_active_power", values, resolution=resolution)


def _add_multi_start(system: SiennaSystem, name: str) -> dict[str, Any]:
    unit = {"id": system.build_with_new_id(), "name": name, "available": True, "bus": 1}
    system.list_records("ThermalMultiStart").append(unit)
    return unit


@given("a project and a Sienna system document whose HDF5 series file is beside it")
def _(sienna_import_context: SiennaImportContext) -> None:
    Project.create(PROJECT)
    sienna_import_context.write(read_c_sys5())


@given(
    "a Sienna system document holding a ThermalMultiStart, which Composer does not model, with "
    "its own SingleTimeSeries at a different resolution from the load series"
)
def _(sienna_import_context: SiennaImportContext) -> None:
    system = read_c_sys5()
    unit = _add_multi_start(system, "multi-1")
    values = np.linspace(0.1, 0.9, 96)
    row = system.add_series(
        unit, "ThermalMultiStart", "max_active_power", values, resolution="PT30M"
    )
    sienna_import_context.expected = {"unit": unit, "row": row}
    sienna_import_context.write(system)


@given(
    "a Sienna system document holding an area interchange, a dynamic inverter, a plant "
    "association and a Deterministic forecast"
)
def _(sienna_import_context: SiennaImportContext, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    system = read_c_sys5()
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
    converter = {"id": system.build_with_new_id(), "rated_voltage": 690.0, "rated_current": 100.0}
    system.list_records("AverageConverter").append(converter)
    plant = {"id": system.build_with_new_id(), "name": "plant-1"}
    system.document["supplemental_attributes"].append(plant)
    association = {"plant_id": plant["id"], "entity_id": 7, "group_index": 1}
    system.document["plant_associations"].append(association)
    load = system.find_record("PowerLoad", "Bus2")
    forecast = system.add_series(
        load,
        "PowerLoad",
        "forecast_max_active_power",
        np.linspace(0.1, 2.4, 24).reshape(12, 2),
        series_type="Deterministic",
        horizon="PT12H",
        interval="PT12H",
        count=2,
    )
    sienna_import_context.expected = {
        "components": {"AreaInterchange": [interchange], "AverageConverter": [converter]},
        "plant_associations": [association],
        "supplemental_attributes": [plant],
        "forecast": forecast,
        "log": caplog,
    }
    sienna_import_context.write(system)


@given("a Sienna system document whose schema version the pinned Sienna models do not accept")
def _(sienna_import_context: SiennaImportContext) -> None:
    system = read_c_sys5()
    system.document["schema_version"] = "0.3.0"
    sienna_import_context.write(system)


@given("a Sienna system document that names a series file which is not present")
def _(sienna_import_context: SiennaImportContext) -> None:
    sienna_import_context.write(read_c_sys5())
    (sienna_import_context.directory / "c_sys5.h5").unlink()


@given(
    "a Sienna system document whose load series are hourly for one year and whose one wind "
    "series is hourly for one week"
)
def _(sienna_import_context: SiennaImportContext) -> None:
    system = read_c_sys5()
    _set_load_series(system, 8760)
    _add_wind(system, 168, "PT1H")
    sienna_import_context.write(system)


@given(
    "a Sienna system document whose load series are hourly over one day and whose wind series "
    "is at 30 minutes over the same day"
)
def _(sienna_import_context: SiennaImportContext) -> None:
    system = read_c_sys5()
    _set_load_series(system, 24)
    _add_wind(system, 48, "PT30M")
    sienna_import_context.write(system)


@given('a Sienna system document holding two ThermalStandard components named "gas-1"')
def _(sienna_import_context: SiennaImportContext) -> None:
    system = read_c_sys5()
    for record in system.list_records("ThermalStandard")[:2]:
        record["name"] = "gas-1"
    sienna_import_context.write(system)


@given(
    'a Sienna system document holding a ThermalStandard named "unit-1" and a ThermalMultiStart '
    'named "unit-1"'
)
def _(sienna_import_context: SiennaImportContext) -> None:
    system = read_c_sys5()
    system.list_records("ThermalStandard")[0]["name"] = "unit-1"
    _add_multi_start(system, "unit-1")
    sienna_import_context.write(system)


@given("a Sienna system document with no series")
def _(sienna_import_context: SiennaImportContext) -> None:
    system = read_c_sys5()
    system.document["time_series_associations"] = []
    system.document["time_series_storage_file"] = None
    system.arrays.clear()
    sienna_import_context.write(system)


@given(parsers.parse('a Sienna system document whose time_series_storage_file is "{value}"'))
def _(sienna_import_context: SiennaImportContext, value: str) -> None:
    system = read_c_sys5()
    system.document["time_series_storage_file"] = None
    sienna_import_context.write(system)
    system.document["time_series_storage_file"] = value
    assert sienna_import_context.path is not None
    sienna_import_context.path.write_text(json.dumps(system.document), encoding="utf-8")
    # A relative name gets a real file where it points, so only the refusal stops the read.
    if not Path(value).is_absolute():
        target = sienna_import_context.directory / value
        target.parent.mkdir(parents=True, exist_ok=True)
        write_series_file(target, system.list_rows(), system.arrays)


@given(parsers.parse("a Sienna system document and an HDF5 series file holding {link}"))
def _(sienna_import_context: SiennaImportContext, link: str) -> None:
    sienna_import_context.write(read_c_sys5())
    other = sienna_import_context.directory / "other.h5"
    with h5py.File(other, "w") as file:
        file.create_dataset("data", data=np.zeros(48))
    name = _LINK_NAMES[link]
    with h5py.File(sienna_import_context.directory / "c_sys5.h5", "a") as file:
        if name == "linked":
            file[SINGLE][name] = h5py.ExternalLink("other.h5", "/data")
        else:
            layout = h5py.VirtualLayout(shape=(48,), dtype="f8")
            layout[:] = h5py.VirtualSource(str(other), "data", shape=(48,))
            file[SINGLE].create_virtual_dataset(name, layout)
    sienna_import_context.expected = {"link": f"{SINGLE}/{name}"}


@given(
    'a Sienna system document holding a ThermalStandard "gas-1" whose active_power_limits is a '
    "text value"
)
def _(sienna_import_context: SiennaImportContext) -> None:
    system = read_c_sys5()
    record = system.list_records("ThermalStandard")[0]
    record["name"] = "gas-1"
    record["active_power_limits"] = "100 to 200"
    sienna_import_context.write(system)


@when("the modeller imports the document as a Sienna network")
def _(sienna_import_context: SiennaImportContext) -> None:
    path = sienna_import_context.path
    assert path is not None, "no document has been written"
    _capture(
        sienna_import_context, lambda: Network.load_network_file(FRAMEWORK, path, name=NETWORK)
    )


@when("the modeller imports the document as a Sienna network and saves it")
def _(sienna_import_context: SiennaImportContext) -> None:
    path = sienna_import_context.path
    assert path is not None, "no document has been written"
    Project.create(PROJECT)

    def import_and_save() -> Network:
        network = Network.load_network_file(FRAMEWORK, path, name=NETWORK)
        network.project_name = PROJECT
        network.save(title="import")
        return Project.get(PROJECT).get_network(NETWORK)

    _capture(sienna_import_context, import_and_save)


@then("the import succeeds")
def _(sienna_import_context: SiennaImportContext) -> None:
    assert sienna_import_context.imported.name == NETWORK


@then(
    "the network has one component per bus, branch, load, generator and storage unit in the "
    "document"
)
def _(sienna_import_context: SiennaImportContext) -> None:
    expected = Counter(t for t, _ in _list_modelled(sienna_import_context.held_system))
    held = Counter(c.component_type for c in sienna_import_context.imported.components)
    assert held == expected


@then(
    "each component's attributes equal the document's, with the units attribute the document "
    "gives, and its Sienna id"
)
def _(sienna_import_context: SiennaImportContext) -> None:
    modelled = _list_modelled(sienna_import_context.held_system)
    names = {record["id"]: _name(t, record) for t, record in modelled}
    for component_type, record in modelled:
        component = _find_component(sienna_import_context.imported, component_type, record)
        expected = _expect_attributes(component_type, record, names)
        held = {attribute: component.metadata.get(attribute) for attribute in expected}
        assert held == expected, (component_type, record["id"])


@then(
    "each SingleTimeSeries attached to one of those components is a series on it, holding the "
    "numbers the HDF5 file holds"
)
def _(sienna_import_context: SiennaImportContext) -> None:
    system = sienna_import_context.held_system
    rows = _list_modelled_rows(system)
    assert rows, "the document holds no modelled series"
    for component_type, record, row in rows:
        component = _find_component(sienna_import_context.imported, component_type, record)
        held = component.find_value(f"series[name={row['name']}]")
        assert not isinstance(held, float | None), (component_type, row["name"])
        assert held.tolist() == system.arrays[row["uri"]].tolist(), (component_type, row["name"])


@then(
    "each series' association fields other than its values, such as its units system, are "
    "input attributes of the component addressed by the series name"
)
def _(sienna_import_context: SiennaImportContext) -> None:
    for component_type, record, row in _list_modelled_rows(sienna_import_context.held_system):
        component = _find_component(sienna_import_context.imported, component_type, record)
        expected = {field: row[field] for field in SERIES_INFO_FIELDS if row.get(field) is not None}
        assert expected["unit_system"] == "COMPONENT_BASE"
        held = {
            field: component.metadata.get(f"series_info[name={row['name']},field={field}]")
            for field in expected
        }
        assert held == expected, (component_type, row["name"])


@then(
    "the network's time axis is the common axis of those series, with their resolution as its "
    "resolution"
)
def _(sienna_import_context: SiennaImportContext) -> None:
    expected = _expect_time_axis(sienna_import_context.held_system.list_rows())
    network = sienna_import_context.imported
    assert (network.timesteps, network.resolution) == expected


@then("the ThermalMultiStart and its series are carried data")
def _(sienna_import_context: SiennaImportContext) -> None:
    network = sienna_import_context.imported
    unit, row = sienna_import_context.expected["unit"], sienna_import_context.expected["row"]
    carried = _read_carried(network)
    assert carried["components"]["ThermalMultiStart"] == [unit]
    assert row in carried["time_series_associations"]
    assert network.find_component("ThermalMultiStart", unit["name"]) is None


@then("the network's time axis is the common axis of the modelled components' series alone")
def _(sienna_import_context: SiennaImportContext) -> None:
    rows = [row for _, _, row in _list_modelled_rows(sienna_import_context.held_system)]
    network = sienna_import_context.imported
    assert (network.timesteps, network.resolution) == _expect_time_axis(rows)


@then("the carried series file holds the ThermalMultiStart's series unchanged")
def _(sienna_import_context: SiennaImportContext) -> None:
    digest = sienna_import_context.expected["row"]["uri"]
    held = _read_carried_array(sienna_import_context.imported, digest)
    assert held.tolist() == sienna_import_context.held_system.arrays[digest].tolist()


@then(
    "the import log names each carried component type with its count, each carried association "
    "table and the number of carried forecasts"
)
def _(sienna_import_context: SiennaImportContext) -> None:
    assert sienna_import_context.imported.name == NETWORK
    caplog: pytest.LogCaptureFixture = sienna_import_context.expected["log"]
    logged = "\n".join(r.getMessage() for r in caplog.records if r.name.startswith("tz_ps_"))
    for expected in (
        "1 AreaInterchange",
        "1 AverageConverter",
        "plant_associations",
        "1 forecast",
    ):
        assert expected in logged, (expected, logged)


@then("the import log reports no import warning")
def _(sienna_import_context: SiennaImportContext) -> None:
    caplog: pytest.LogCaptureFixture = sienna_import_context.expected["log"]
    assert [r.getMessage() for r in caplog.records if r.levelno >= logging.WARNING] == []


@then("the carried data holds the carried parts of the document unchanged")
def _(sienna_import_context: SiennaImportContext) -> None:
    network = sienna_import_context.imported
    expected = sienna_import_context.expected
    carried = _read_carried(network)
    for component_type, records in expected["components"].items():
        assert carried["components"][component_type] == records
    assert carried["plant_associations"] == expected["plant_associations"]
    assert carried["supplemental_attributes"] == expected["supplemental_attributes"]
    forecast = expected["forecast"]
    assert forecast in carried["time_series_associations"]
    held = _read_carried_array(network, forecast["uri"])
    assert held.tolist() == sienna_import_context.held_system.arrays[forecast["uri"]].tolist()


@then(parsers.parse('the import is refused with reason "{slug}"'))
def _(sienna_import_context: SiennaImportContext, slug: str) -> None:
    refusal = sienna_import_context.refusal
    expected = "file_not_found" if slug == "missing-series-file" else "unreadable_content"
    assert (refusal.reason, refusal.detail.split(":")[0]) == (expected, slug), refusal


@then("the refusal names the document's version and the version Composer supports")
def _(sienna_import_context: SiennaImportContext) -> None:
    detail = sienna_import_context.refusal.detail
    assert "0.3.0" in detail and "0.2.0" in detail, detail


@then("the refusal names the file the document expects")
def _(sienna_import_context: SiennaImportContext) -> None:
    assert "c_sys5.h5" in (sienna_import_context.refusal.detail)


@then("the refusal names the series that disagree")
def _(sienna_import_context: SiennaImportContext) -> None:
    detail = sienna_import_context.refusal.detail
    for named in ("RenewableDispatch wind max_active_power", "PowerLoad Bus2 max_active_power"):
        assert named in detail, detail


@then("the refusal names the type and the name")
def _(sienna_import_context: SiennaImportContext) -> None:
    detail = sienna_import_context.refusal.detail
    assert "ThermalStandard" in detail and "gas-1" in detail, detail


@then(
    'the network has a ThermalStandard "unit-1" and the carried data holds a ThermalMultiStart '
    '"unit-1"'
)
def _(sienna_import_context: SiennaImportContext) -> None:
    network = sienna_import_context.imported
    assert network.find_component("ThermalStandard", "unit-1") is not None
    carried = _read_carried(network)["components"]["ThermalMultiStart"]
    assert [record["name"] for record in carried] == ["unit-1"]


@then("the import succeeds and the network has no time axis")
def _(sienna_import_context: SiennaImportContext) -> None:
    network = sienna_import_context.imported
    assert network.version is not None, "the network was not saved"
    assert (network.timesteps, network.resolution) == ((), None)


@then("the imported network validates without a problem")
def _(sienna_import_context: SiennaImportContext) -> None:
    sienna_import_context.imported.validate()


@then(
    parsers.re(
        r'the import is refused with the reason "(?P<reason>[^"]+)", and the detail names '
        r'"(?P<named>[^"]+)"'
    )
)
def _(sienna_import_context: SiennaImportContext, reason: str, named: str) -> None:
    refusal = sienna_import_context.refusal
    assert refusal.reason == reason, refusal
    assert named in refusal.detail, refusal.detail


@then(
    parsers.re(
        r'the import is refused with the reason "(?P<reason>[^"]+)", and the detail names the link'
    )
)
def _(sienna_import_context: SiennaImportContext, reason: str) -> None:
    refusal = sienna_import_context.refusal
    assert refusal.reason == reason, refusal
    assert sienna_import_context.expected["link"] in refusal.detail, refusal.detail


@then(parsers.re(r'the import is refused with the reason "(?P<reason>[^"]+)"'))
def _(sienna_import_context: SiennaImportContext, reason: str) -> None:
    assert sienna_import_context.refusal.reason == reason


@then('the detail names "ThermalStandard", "gas-1" and the power-openapi-models validation error')
def _(sienna_import_context: SiennaImportContext) -> None:
    detail = sienna_import_context.refusal.detail
    for named in ("ThermalStandard", "gas-1", "active_power_limits", "Input should be"):
        assert named in detail, detail


@then("no network is created")
def _(sienna_import_context: SiennaImportContext) -> None:
    assert sienna_import_context.network is None


# -- over HTTP ------------------------------------------------------------------------------

_Part = tuple[str, tuple[str | None, bytes, str | None]]
_PYPSA_FILE = PYPSA_FIXTURES / "example_3.nc"


def _start_api(context: SiennaImportContext, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    if context.config:
        monkeypatch.setenv(ENV_VAR, json.dumps(context.config))
        clear_dependencies()
    context.client = build_client(context.stack)
    assert create_project(context.client, PROJECT).status_code == 201
    return context.client


def _build_document_part(context: SiennaImportContext) -> _Part:
    assert context.path is not None, "no document has been written"
    return "file", (context.path.name, context.path.read_bytes(), "application/json")


def _build_series_part(context: SiennaImportContext, file_name: str = "c_sys5.h5") -> _Part:
    content = (context.directory / "c_sys5.h5").read_bytes()
    return "series_file", (file_name, content, "application/x-hdf5")


def _build_notes_part() -> _Part:
    return "notes", (None, b"uploaded by a scenario", None)


def _encode_raw_form(parts: list[_Part]) -> tuple[bytes, str]:
    boundary = "scenario-boundary"
    chunks: list[bytes] = []
    for part_name, (file_name, content, media_type) in parts:
        disposition = f'form-data; name="{part_name}"'
        if file_name is not None:
            disposition += f'; filename="{file_name}"'
        head = f"--{boundary}\r\nContent-Disposition: {disposition}\r\n"
        if media_type is not None:
            head += f"Content-Type: {media_type}\r\n"
        chunks += [f"{head}\r\n".encode(), content, b"\r\n"]
    chunks.append(f"--{boundary}--\r\n".encode())
    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


def _send(context: SiennaImportContext, parts: list[_Part], framework: str = FRAMEWORK) -> None:
    """Posts the parts in the order given and, once the import is accepted, polls it until it
    ends."""
    client = context.held_client
    url = f"/api/projects/{PROJECT}/networks:import"
    params = {"name": NETWORK, "framework": framework}
    response: Response
    if any(file_name and "\0" in file_name for _, (file_name, _, _) in parts):
        # httpx percent-encodes a NUL in a file name, so the body is written by hand, as a
        # client sending the raw byte would.
        body, content_type = _encode_raw_form(parts)
        response = client.post(
            url, params=params, content=body, headers={"content-type": content_type}
        )
    else:
        response = client.post(url, params=params, files=parts)
    context.response = response
    if response.status_code != 202:
        return
    location = response.headers["Location"]
    deadline = time.monotonic() + _POLL_TIMEOUT_SECONDS
    while context.response.json()["status"] not in ("succeeded", "failed"):
        assert time.monotonic() < deadline, f"the import never ended: {context.response.json()}"
        time.sleep(0.02)
        context.response = get(client, location)


def _list_component_counts(network: Network) -> Counter[str]:
    return Counter(component.component_type for component in network.components)


def _dump_components(network: Network) -> dict[tuple[str, str], Any]:
    return {(c.component_type, c.name): c.model_dump(mode="json") for c in network.components}


@given("a project and the Sienna test system c_sys5 as a system document and its HDF5 series file")
def _(sienna_import_context: SiennaImportContext) -> None:
    sienna_import_context.write(read_c_sys5())


@given('a Sienna system document that names the series file "c_sys5.h5"')
@given("a Sienna system document that names the series file c_sys5.h5")
def _(sienna_import_context: SiennaImportContext) -> None:
    sienna_import_context.write(read_c_sys5())


@given("a Sienna system document that names no series file")
def _(sienna_import_context: SiennaImportContext) -> None:
    sienna_import_context.write(read_c_sys5())
    system = sienna_import_context.held_system
    system.document["time_series_associations"] = []
    system.document["time_series_storage_file"] = None
    assert sienna_import_context.path is not None
    sienna_import_context.path.write_text(json.dumps(system.document), encoding="utf-8")


@given("a carried data cap of 50 kB and a Sienna system document whose forecasts are 200 kB")
def _(sienna_import_context: SiennaImportContext) -> None:
    system = read_c_sys5()
    load = system.find_record("PowerLoad", "Bus2")
    # 25,000 float64 values: 200,000 bytes.
    system.add_series(
        load,
        "PowerLoad",
        "forecast_max_active_power",
        np.linspace(0.1, 2.4, 25_000).reshape(12_500, 2),
        series_type="Deterministic",
        horizon="PT12500H",
        interval="PT12500H",
        count=2,
    )
    sienna_import_context.config = {"storage": {"attachment_cap_bytes": 50_000}}
    sienna_import_context.write(system)


@given(
    "a project, the Sienna test system c_sys5 as a system document and its HDF5 series file, "
    "and a PyPSA network as a NetCDF file"
)
def _(sienna_import_context: SiennaImportContext) -> None:
    sienna_import_context.write(read_c_sys5())


@when(
    "a client imports it as a Sienna network with the document as the file part and the series "
    "file as a second part of the same request, and polls the import to completion"
)
def _(sienna_import_context: SiennaImportContext, monkeypatch: pytest.MonkeyPatch) -> None:
    _start_api(sienna_import_context, monkeypatch)
    parts = [_build_document_part(sienna_import_context), _build_series_part(sienna_import_context)]
    _send(sienna_import_context, parts)


@when(parsers.parse("a client imports it over HTTP with {parts}"))
def _(
    sienna_import_context: SiennaImportContext, monkeypatch: pytest.MonkeyPatch, parts: str
) -> None:
    document = _build_document_part(sienna_import_context)
    series = _build_series_part(sienna_import_context)
    if parts == "a file part and a series_file part larger than max_import_bytes":
        limit = len(document[1][1])
        sienna_import_context.config = {"http_server": {"max_import_bytes": limit}}
        series = "series_file", ("c_sys5.h5", b"\0" * (limit + 1), "application/x-hdf5")
    chosen = {
        "the document as the only file part": [document],
        "the series_file part first and the file part second": [series, document],
        "a file part and a series_file part": [document, series],
        "a file part and a series_file part uploaded as other.h5": [
            document,
            _build_series_part(sienna_import_context, "other.h5"),
        ],
        "a series_file part and no file part": [series],
        "a file part and a series_file part larger than max_import_bytes": [document, series],
        "a file part and a series_file part uploaded under a name holding NUL": [
            document,
            _build_series_part(sienna_import_context, "c_sys5\0.h5"),
        ],
    }
    _start_api(sienna_import_context, monkeypatch)
    if parts == "the document as the only file part":
        # Another upload waiting in staging under the name the document gives must not be
        # read as this one's series file.
        staging = get_import_staging_space().directory
        staging.mkdir(parents=True, exist_ok=True)
        (staging / "c_sys5.h5").write_bytes(
            (sienna_import_context.directory / "c_sys5.h5").read_bytes()
        )
    _send(sienna_import_context, chosen[parts])


@when(
    parsers.parse(
        'a client imports the {framework} file over HTTP with a part named "notes" {where}'
    )
)
def _(
    sienna_import_context: SiennaImportContext,
    monkeypatch: pytest.MonkeyPatch,
    framework: str,
    where: str,
) -> None:
    _start_api(sienna_import_context, monkeypatch)
    notes = _build_notes_part()
    if framework == FRAMEWORK:
        files = [
            _build_document_part(sienna_import_context),
            _build_series_part(sienna_import_context),
        ]
    else:
        files = [("file", (_PYPSA_FILE.name, _PYPSA_FILE.read_bytes(), "application/x-netcdf"))]
    parts = [notes, *files] if where == "before the file part" else [*files, notes]
    _send(sienna_import_context, parts, "pypsa" if framework == "PyPSA" else FRAMEWORK)


@then(
    "the network has the same components, attribute values and series as the network the Python "
    "import of the same files gives"
)
def _(sienna_import_context: SiennaImportContext) -> None:
    assert sienna_import_context.path is not None
    imported = sienna_import_context.imported
    loaded = Network.load_network_file(FRAMEWORK, sienna_import_context.path, name=NETWORK)
    assert _dump_components(imported) == _dump_components(loaded)
    assert (imported.timesteps, imported.resolution) == (loaded.timesteps, loaded.resolution)
    assert imported.model.attachments == loaded.model.attachments


@then(parsers.parse('the import\'s refusal names "{named}"'))
def _(sienna_import_context: SiennaImportContext, named: str) -> None:
    assert named in sienna_import_context.refusal.detail, sienna_import_context.refusal


@then("the refusal names the size and the cap")
def _(sienna_import_context: SiennaImportContext) -> None:
    detail = sienna_import_context.refusal.detail
    assert re.search(r"\b\d{6,} bytes\b", detail) and "50000 bytes" in detail, detail


@then("the request is refused and says the file part must come first")
def _(sienna_import_context: SiennaImportContext) -> None:
    response = sienna_import_context.response
    assert response is not None and response.status_code == 422, response
    assert "must come first" in response.text, response.text


@then("the import is refused and names the series_file part the document does not name")
def _(sienna_import_context: SiennaImportContext) -> None:
    detail = sienna_import_context.refusal.detail
    assert "series_file" in detail and "c_sys5.h5" in detail, detail


@then('the import is refused and names "other.h5" and "c_sys5.h5"')
def _(sienna_import_context: SiennaImportContext) -> None:
    detail = sienna_import_context.refusal.detail
    assert "other.h5" in detail and "c_sys5.h5" in detail, detail


@then('the response is 422 and says a file part named "file" is required')
def _(sienna_import_context: SiennaImportContext) -> None:
    response = sienna_import_context.response
    assert response is not None and response.status_code == 422, response
    assert "a file part named 'file' is required" in response.text, response.text


@then("the response is 422, names the NUL character, and nothing is staged or recorded")
def _(sienna_import_context: SiennaImportContext) -> None:
    response = sienna_import_context.response
    assert response is not None and response.status_code == 422, response
    assert "NUL" in response.text, response.text
    _assert_nothing_is_staged_or_recorded()


def _assert_nothing_is_staged_or_recorded() -> None:
    assert get_import_store().list_pending_dispatches() == []
    staging = get_import_staging_space().directory
    assert not staging.exists() or list(staging.iterdir()) == []


@then("the request is refused with 413 and nothing is staged")
def _(sienna_import_context: SiennaImportContext) -> None:
    response = sienna_import_context.response
    assert response is not None
    assert response.status_code == 413, response.text
    _assert_nothing_is_staged_or_recorded()


@then('the response is 422 and names the part "notes", and no import is recorded')
def _(sienna_import_context: SiennaImportContext) -> None:
    response = sienna_import_context.response
    assert response is not None and response.status_code == 422, response
    assert "notes" in response.text, response.text
    _assert_nothing_is_staged_or_recorded()


@then("the import succeeds and its network holds the file's components")
def _(sienna_import_context: SiennaImportContext) -> None:
    response = sienna_import_context.response
    assert response is not None
    assert response.json()["status"] == "succeeded", response.json()
    held = Project.get(PROJECT).get_network(NETWORK)
    expected = Network.load_network_file("pypsa", _PYPSA_FILE)
    assert _list_component_counts(held) == _list_component_counts(expected)
