from __future__ import annotations

import importlib.metadata
import json
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_models import VersionId
from tz_ps_models.errors import ValueShapeError
from tz_ps_models.framework import Framework

from tests.steps.api_client import build_client, components_url, get, network_url, post
from tests.steps.api_lifecycle import LifecycleContext
from tests.steps.sienna_networks import (
    FRAMEWORK,
    NETWORK,
    PROJECT,
    SNAPSHOTS,
    SiennaContext,
    add_thermal_generator,
    build_document,
    build_network,
    build_thermal_cost,
    build_thermal_record,
    capture,
    import_document,
)
from tz_ps_composer import (
    InvalidComponentAttributesError,
    InvalidNetworkValuesError,
    Network,
    Project,
)
from tz_ps_composer.dependencies import FRAMEWORK_ENTRY_POINT_GROUP

URL_TOKENS = {
    "ACBus": "ac_buses",
    "Arc": "arcs",
    "Line": "lines",
    "TwoWindingTransformer": "two_winding_transformers",
    "TransformerCircuit": "transformer_circuits",
    "Area": "areas",
    "LoadZone": "load_zones",
    "PowerLoad": "power_loads",
    "ThermalStandard": "thermal_standards",
    "RenewableDispatch": "renewable_dispatches",
    "RenewableNonDispatch": "renewable_non_dispatches",
    "HydroDispatch": "hydro_dispatches",
    "EnergyReservoirStorage": "energy_reservoir_storages",
}
MODELLED_TYPES = frozenset(URL_TOKENS)


@pytest.fixture
def sienna_context() -> SiennaContext:
    return SiennaContext()


def _client(context: LifecycleContext) -> Any:
    if context.client is None:
        context.client = build_client(context.stack)
    return context.client


@given("Composer has the Sienna framework installed")
def _(lifecycle_context: LifecycleContext) -> None:
    installed = {
        entry_point.value: entry_point
        for entry_point in importlib.metadata.entry_points(group=FRAMEWORK_ENTRY_POINT_GROUP)
    }
    assert "tz_ps_sienna:SiennaFramework" in installed, sorted(installed)
    Framework.register(installed["tz_ps_sienna:SiennaFramework"].load()())
    _client(lifecycle_context)


@when(
    parsers.parse('a client reads the description of the Sienna component type "{component_type}"')
)
def _(lifecycle_context: LifecycleContext, component_type: str) -> None:
    token = URL_TOKENS[component_type]
    url = f"/api/frameworks/sienna/component-types/{token}?descriptions=true"
    lifecycle_context.response = get(_client(lifecycle_context), url)


def _fields(context: LifecycleContext) -> dict[str, dict[str, Any]]:
    assert context.response is not None
    assert context.response.status_code == 200, context.response.text
    return {field["name"]: field for field in context.response.json()["fields"]}


@then(parsers.parse('"{attribute}" is listed beside its units attribute "{units}"'))
def _(lifecycle_context: LifecycleContext, attribute: str, units: str) -> None:
    fields = _fields(lifecycle_context)
    assert fields[units]["value_type"] == "string", fields[units]
    assert f"per {units}" in fields[attribute]["description"], fields[attribute]


@then(
    parsers.parse(
        'the description of "{attribute}" states that a value is natural units or per-unit '
        "of the component's base power"
    )
)
def _(lifecycle_context: LifecycleContext, attribute: str) -> None:
    description = _fields(lifecycle_context)[attribute]["description"]
    assert "natural units" in description, description
    assert "per unit of the component's base_power" in description, description


@when(
    parsers.parse(
        'a client reads the descriptions of the Sienna component types "{first}" and "{second}"'
    )
)
def _(lifecycle_context: LifecycleContext, first: str, second: str) -> None:
    for component_type in (first, second):
        url = f"/api/frameworks/sienna/component-types/{URL_TOKENS[component_type]}"
        lifecycle_context.recorded.append(get(_client(lifecycle_context), url))


def _recorded_fields(context: LifecycleContext, component_type: str) -> dict[str, Any]:
    body = next(
        response.json()
        for response in context.recorded
        if response.json()["component_type"] == component_type
    )
    return {field["name"]: field for field in body["fields"]}


def _assert_required_reference(field: dict[str, Any], target: str) -> None:
    assert field["value_type"] == "string", field
    assert field["references"]["kind"] == "component", field
    assert field["references"]["component_types"] == [target], field
    assert field["references"]["strength"] == "required", field


@then(parsers.parse('the Line\'s "{attribute}" is described as a required reference to an Arc'))
def _(lifecycle_context: LifecycleContext, attribute: str) -> None:
    _assert_required_reference(_recorded_fields(lifecycle_context, "Line")[attribute], "Arc")


@then(
    parsers.parse(
        'the Arc\'s "{first}" and "{second}" are each described as a required reference to an ACBus'
    )
)
def _(lifecycle_context: LifecycleContext, first: str, second: str) -> None:
    fields = _recorded_fields(lifecycle_context, "Arc")
    for attribute in (first, second):
        _assert_required_reference(fields[attribute], "ACBus")


@then(
    parsers.parse('a Line whose arc names no bus is reported by validate(), at the arc\'s "{end}"')
)
def _(end: str) -> None:
    network = Network("arc-check", FRAMEWORK)
    network.add_component("ACBus", "north", number=1)
    network.add_component("Arc", "north-south", from_id="north", to_id="south")
    network.add_component("Line", "north-south", arc="north-south")

    with pytest.raises(InvalidNetworkValuesError) as refused:
        network.validate()

    assert [problem.location for problem in refused.value.problems] == [f"Arc.north-south.{end}"]


@when("a client lists the frameworks and reads each Sienna component type")
def _(lifecycle_context: LifecycleContext) -> None:
    client = _client(lifecycle_context)
    lifecycle_context.response = get(client, "/api/frameworks")
    lifecycle_context.recorded = [
        get(client, f"/api/frameworks/sienna/component-types/{token}")
        for token in URL_TOKENS.values()
    ]


@then("Sienna appears with its version and component type count")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.response is not None
    listed = [i for i in lifecycle_context.response.json()["items"] if i["name"] == FRAMEWORK]
    assert [(i["version"], i["component_type_count"]) for i in listed] == [("0.2.0", 13)]


@then("each component type lists its attributes")
def _(lifecycle_context: LifecycleContext) -> None:
    assert len(lifecycle_context.recorded) == len(URL_TOKENS)
    for response in lifecycle_context.recorded:
        assert response.status_code == 200, response.text
        fields = {field["name"] for field in response.json()["fields"]}
        assert "id" in fields, response.json()["component_type"]
        assert len(fields) > 2, response.json()["component_type"]


@then("its component types are the thirteen economic dispatch needs")
def _(lifecycle_context: LifecycleContext) -> None:
    response = get(_client(lifecycle_context), "/api/frameworks/sienna/component-types")
    assert response.status_code == 200, response.text
    names = [item["component_type"] for item in response.json()["items"]]
    assert sorted(names) == sorted(MODELLED_TYPES)


@given(parsers.parse("a saved Sienna network whose highest Sienna id is {highest:d}"))
def _(sienna_context: SiennaContext, highest: int) -> None:
    document = build_document(
        {
            "ACBus": [{"id": 1, "name": "north", "number": 1, "available": True}],
            "ThermalStandard": [build_thermal_record(highest, "gas-1", bus=1)],
        }
    )
    sienna_context.network = import_document(document, saved=True)


@when(parsers.parse('the modeller adds a ThermalStandard "{name}" at an existing bus and saves'))
def _(sienna_context: SiennaContext, name: str) -> None:
    add_thermal_generator(sienna_context.held, name)
    sienna_context.held.save(title=f"add {name}")


def _read_saved_id(component_type: str, name: str) -> object:
    saved = Project.get(PROJECT).get_network(NETWORK)
    component = saved.find_component(component_type, name)
    assert component is not None, name
    return component.metadata.get("id")


@then(parsers.parse('the saved "{name}" has Sienna id {sienna_id:d}'))
def _(name: str, sienna_id: int) -> None:
    assert _read_saved_id("ThermalStandard", name) == sienna_id


@then("validate() reports no problem on the Sienna network")
def _(sienna_context: SiennaContext) -> None:
    sienna_context.held.validate()


@given(parsers.parse("a saved Sienna network with a generator whose Sienna id is {sienna_id:d}"))
def _(sienna_context: SiennaContext, sienna_id: int) -> None:
    document = build_document(
        {
            "ACBus": [{"id": 1, "name": "north", "number": 1, "available": True}],
            "ThermalStandard": [build_thermal_record(sienna_id, "gas-1", bus=1)],
        }
    )
    sienna_context.network = import_document(document, saved=True)


@when(parsers.parse("the modeller sets the generator's Sienna id to {sienna_id:d}"))
def _(sienna_context: SiennaContext, sienna_id: int) -> None:
    capture(
        sienna_context,
        lambda: sienna_context.held.update_component(
            "ThermalStandard", "gas-1", set={"id": sienna_id}
        ),
    )


@when("the modeller replaces the generator with add_or_replace_component and saves")
def _(sienna_context: SiennaContext) -> None:
    network = sienna_context.held
    network.add_or_replace_component(
        "ThermalStandard",
        "gas-1",
        bus="north",
        available=True,
        active_power=120.0,
        reactive_power=0.0,
        rating=400.0,
        base_power=100.0,
        power_units="NATURAL_UNITS",
    )
    network.save(title="replace gas-1")


@when("the modeller clears the generator's Sienna id")
def _(sienna_context: SiennaContext) -> None:
    capture(
        sienna_context,
        lambda: sienna_context.held.update_component("ThermalStandard", "gas-1", clear=["id"]),
    )


@given(parsers.parse('a saved Sienna network with a ThermalStandard "{name}" added in Composer'))
def _(sienna_context: SiennaContext, name: str) -> None:
    network = build_network(saved=True)
    add_thermal_generator(network, name)
    network.save(title=f"add {name}")
    sienna_context.network = network
    sienna_context.given_id = _read_saved_id("ThermalStandard", name)


@when(parsers.parse('the modeller sets the Sienna id of "{name}" to {sienna_id:d}'))
def _(sienna_context: SiennaContext, name: str, sienna_id: int) -> None:
    capture(
        sienna_context,
        lambda: sienna_context.held.get_component_handle("ThermalStandard", name).set(id=sienna_id),
    )


def _assert_read_only_refusal(context: SiennaContext) -> None:
    error = context.error
    # A handle reports a refused value as a ValueShapeError, an update as an
    # InvalidComponentAttributesError; each carries one failure per attribute.
    assert isinstance(error, (InvalidComponentAttributesError, ValueShapeError)), repr(error)
    assert [(failure.attribute, failure.message) for failure in error.failures] == [
        ("id", "is read-only")
    ], error.failures


@then("the edit is refused and names the id as read-only")
def _(sienna_context: SiennaContext) -> None:
    _assert_read_only_refusal(sienna_context)


@then(parsers.parse('the edit of "{name}" is refused and names the id as read-only'))
def _(sienna_context: SiennaContext, name: str) -> None:
    _assert_read_only_refusal(sienna_context)


@then(parsers.parse('"{name}" keeps the Sienna id it was given when it was added'))
def _(sienna_context: SiennaContext, name: str) -> None:
    assert isinstance(sienna_context.given_id, int)
    held = sienna_context.held.find_component("ThermalStandard", name)
    assert held is not None
    assert held.metadata.get("id") == sienna_context.given_id


@then(parsers.parse("the generator's Sienna id is still {sienna_id:d}"))
def _(sienna_context: SiennaContext, sienna_id: int) -> None:
    held = sienna_context.held.find_component("ThermalStandard", "gas-1")
    assert held is not None
    assert held.metadata.get("id") == sienna_id
    assert _read_saved_id("ThermalStandard", "gas-1") == sienna_id


@given(
    parsers.parse(
        'a saved Sienna network with a ThermalStandard "{name}" whose Sienna id is '
        "{sienna_id:d}, served over HTTP"
    )
)
def _(
    sienna_context: SiennaContext, lifecycle_context: LifecycleContext, name: str, sienna_id: int
) -> None:
    document = build_document(
        {
            "ACBus": [{"id": 1, "name": "north", "number": 1, "available": True}],
            "ThermalStandard": [build_thermal_record(sienna_id, name, bus=1)],
        }
    )
    sienna_context.network = import_document(document, saved=True)
    _client(lifecycle_context)


@when(parsers.parse('a client sends an update for "{name}" that sets its Sienna id to {value:d}'))
def _(lifecycle_context: LifecycleContext, name: str, value: int) -> None:
    operation = {"op": "update", "type": "thermal_standards", "name": name, "body": {"id": value}}
    lifecycle_context.response = post(
        _client(lifecycle_context),
        f"{network_url(PROJECT, NETWORK)}/components:batch",
        {"operations": [operation]},
    )


@then('the response is 422 "invalid-component-attributes" with an error entry at the Sienna id')
def _(lifecycle_context: LifecycleContext) -> None:
    response = lifecycle_context.response
    assert response is not None
    assert response.status_code == 422, response.text
    body = response.json()
    assert body["type"] == "/problems/invalid-component-attributes", body
    assert [error["location"] for error in body["errors"]] == ["operations[0].id"], body


@then(parsers.parse('the Sienna description of ThermalStandard marks "{attribute}" as read-only'))
def _(lifecycle_context: LifecycleContext, attribute: str) -> None:
    url = "/api/frameworks/sienna/component-types/thermal_standards"
    response = get(_client(lifecycle_context), url)
    fields = {field["name"]: field for field in response.json()["fields"]}
    assert fields[attribute]["is_read_only"] is True, fields[attribute]
    assert fields["active_power"]["is_read_only"] is False, fields["active_power"]


@then(parsers.parse('"{name}" still has Sienna id {sienna_id:d}'))
def _(lifecycle_context: LifecycleContext, name: str, sienna_id: int) -> None:
    url = components_url("thermal_standards", PROJECT, NETWORK)
    response = get(_client(lifecycle_context), url)
    [held] = [item for item in response.json()["items"] if item["name"] == name]
    assert held["id"] == sienna_id, held


@given(
    parsers.parse(
        'a later version in which the modeller added a ThermalStandard "{name}", which got '
        "Sienna id {sienna_id:d}"
    )
)
def _(sienna_context: SiennaContext, name: str, sienna_id: int) -> None:
    network = sienna_context.held
    sienna_context.versions.append(str(network.version))
    add_thermal_generator(network, name)
    network.save(title=f"add {name}")
    assert _read_saved_id("ThermalStandard", name) == sienna_id


@when(
    parsers.parse(
        'the modeller restores the first version, adds a ThermalStandard "{name}" and saves'
    )
)
def _(sienna_context: SiennaContext, name: str) -> None:
    project = Project.get(PROJECT)
    project.restore_version(NETWORK, VersionId(sienna_context.versions[0]))
    network = project.get_network(NETWORK)
    add_thermal_generator(network, name)
    network.save(title=f"add {name}")


@then(
    parsers.parse(
        'in every version of the network, Sienna id {sienna_id:d} belongs to "{name}" alone'
    )
)
def _(sienna_context: SiennaContext, sienna_id: int, name: str) -> None:
    project = Project.get(PROJECT)
    versions = project.get_network(NETWORK).list_versions()
    assert len(versions) == 4, versions
    for version in versions:
        held = project.get_network(NETWORK, version_id=version.version_id)
        owners = [c.name for c in held.components if c.metadata.get("id") == sienna_id]
        assert owners in ([], [name]), (version.version_number, owners)


@given("a Sienna network holding a carried ThermalMultiStart that references an ACBus")
def _(sienna_context: SiennaContext) -> None:
    document = build_document(
        {
            "ACBus": [{"id": 1, "name": "north", "number": 1, "available": True}],
            "ThermalMultiStart": [build_thermal_record(2, "ms-1", bus=1)],
        }
    )
    sienna_context.network = import_document(document, saved=False)


@when("a client lists the framework's component types")
def _(lifecycle_context: LifecycleContext) -> None:
    url = "/api/frameworks/sienna/component-types"
    lifecycle_context.response = get(_client(lifecycle_context), url)


@then(parsers.parse('"{component_type}" is not among them'))
def _(lifecycle_context: LifecycleContext, component_type: str) -> None:
    assert lifecycle_context.response is not None
    names = [item["component_type"] for item in lifecycle_context.response.json()["items"]]
    assert set(names) >= MODELLED_TYPES
    assert component_type not in names


@then("validate() reports the carried ThermalMultiStart when its bus is missing")
def _(sienna_context: SiennaContext) -> None:
    network = sienna_context.held
    network.validate()
    network.remove_component("ACBus", "north")

    with pytest.raises(InvalidNetworkValuesError) as refused:
        network.validate()

    assert [problem.location for problem in refused.value.problems] == [
        "ThermalMultiStart.ms-1.bus"
    ], refused.value.problems


@given("a saved Sienna network with a thermal generator")
def _(sienna_context: SiennaContext) -> None:
    network = build_network(saved=True)
    add_thermal_generator(network, "gas-1", operation_cost=build_thermal_cost(20.0))
    info = network.save(title="first")
    sienna_context.versions.append(str(info.version_id))
    sienna_context.network = network


@when(parsers.parse("the modeller sets the generator's variable cost to {cost:g} and saves"))
def _(sienna_context: SiennaContext, cost: float) -> None:
    network = sienna_context.held
    network.update_component(
        "ThermalStandard", "gas-1", set={"operation_cost": build_thermal_cost(cost)}
    )
    network.save(title="change the cost")


def _read_variable_cost(version_id: str | None) -> float:
    project = Project.get(PROJECT)
    version = None if version_id is None else VersionId(version_id)
    held = project.get_network(NETWORK, version_id=version).find_component(
        "ThermalStandard", "gas-1"
    )
    assert held is not None
    cost = json.loads(str(held.metadata["operation_cost"]))
    curve = cost["variable_operation_cost"]["value_curve"]["function_data"]
    return float(curve["proportional_term"])


@then(parsers.parse("a new version of the network holds a variable cost of {cost:g}"))
def _(sienna_context: SiennaContext, cost: float) -> None:
    assert len(Project.get(PROJECT).list_versions(NETWORK)) == 2
    assert _read_variable_cost(None) == cost


@then(parsers.parse("the previous version still holds a variable cost of {cost:g}"))
def _(sienna_context: SiennaContext, cost: float) -> None:
    assert _read_variable_cost(sienna_context.versions[0]) == cost


DEMAND = "series[name=max_active_power]"
LOAD_SERIES = {"load-1": [0.5, 0.6], "load-2": [0.7, 0.8]}


@given("a saved Sienna network whose loads carry a demand series")
def _(sienna_context: SiennaContext) -> None:
    network = build_network(saved=True)
    network.add_component("ACBus", "north", number=1)
    for name, series in LOAD_SERIES.items():
        network.add_component(
            "PowerLoad", name, bus="north", max_active_power=100.0, **{DEMAND: series}
        )
    network.save(title="loads")
    sienna_context.network = network


@when("the modeller patches one load's demand series for the whole time axis and saves")
def _(sienna_context: SiennaContext) -> None:
    network = sienna_context.held
    network.get_component_handle("PowerLoad", "load-1").set(**{DEMAND: [0.9, 1.0]})
    network.save(title="patch load-1")


def _read_saved_series(name: str) -> list[float]:
    held = Project.get(PROJECT).get_network(NETWORK).find_component("PowerLoad", name)
    assert held is not None
    series = held.find_value(DEMAND)
    assert not isinstance(series, float | None)
    return list(series.tolist())


@then("the saved version reads back the patched series")
def _() -> None:
    assert _read_saved_series("load-1") == [0.9, 1.0]


@then("the other loads' series are unchanged")
def _() -> None:
    assert _read_saved_series("load-2") == [0.7, 0.8]


@when("the modeller sets the generator's active_power_dispatch series")
def _(sienna_context: SiennaContext) -> None:
    series = [50.0] * len(SNAPSHOTS)
    capture(
        sienna_context,
        lambda: sienna_context.held.update_component(
            "ThermalStandard", "gas-1", set={"active_power_dispatch": series}
        ),
    )


@then("the edit is refused and names active_power_dispatch as an output")
def _(sienna_context: SiennaContext) -> None:
    error = sienna_context.error
    assert isinstance(error, InvalidComponentAttributesError), repr(error)
    assert [(failure.attribute, "output" in failure.message) for failure in error.failures] == [
        ("active_power_dispatch", True)
    ], error.failures
