from __future__ import annotations

import importlib.metadata
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_models.framework import Framework

from tests.steps.api_client import build_client, get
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
    url = f"/api/frameworks/sienna/component-types/{token}"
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


@given("a saved Sienna network with a thermal generator")
def _(sienna_context: SiennaContext) -> None:
    network = build_network(saved=True)
    add_thermal_generator(network, "gas-1")
    network.save(title="first")
    sienna_context.network = network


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
