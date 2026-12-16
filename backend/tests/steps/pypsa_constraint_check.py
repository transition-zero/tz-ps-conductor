from __future__ import annotations

import json
from datetime import datetime, timedelta
from typing import Any

from pytest_bdd import given, parsers, then, when

from tests.steps.api_client import (
    add_components,
    create_network,
    create_project,
    network_url,
    post,
    put,
)
from tests.steps.api_lifecycle import LifecycleContext, _body, _client

BATTERY_COMPONENTS: tuple[dict[str, Any], ...] = (
    {"component_type": "Bus", "name": "zone_1"},
    {"component_type": "Bus", "name": "zone_2"},
    {"component_type": "Bus", "name": "zone_3"},
    {
        "component_type": "Link",
        "name": "charger_a",
        "bus0": "zone_1",
        "bus1": "zone_2",
        "carrier": "battery charger",
        "p_nom_extendable": True,
    },
    {
        "component_type": "Link",
        "name": "charger_b",
        "bus0": "zone_1",
        "bus1": "zone_2",
        "carrier": "battery charger",
        "p_nom_extendable": True,
    },
    {
        "component_type": "Link",
        "name": "charger_c",
        "bus0": "zone_3",
        "bus1": "zone_2",
        "carrier": "battery charger",
        "p_nom": 10.0,
    },
    {
        "component_type": "Link",
        "name": "discharger",
        "bus0": "zone_2",
        "bus1": "zone_1",
        "carrier": "battery discharger",
        "p_nom": 10.0,
    },
    {
        "component_type": "Generator",
        "name": "gas",
        "bus": "zone_1",
        "carrier": "gas",
        "p_nom": 100.0,
    },
    {
        "component_type": "Generator",
        "name": "wind",
        "bus": "zone_1",
        "carrier": "wind",
        "p_nom_extendable": True,
    },
    {"component_type": "Load", "name": "demand", "bus": "zone_1", "p_set": 30.0},
)


def _check_url(project: str = "acme", network: str = "baseline") -> str:
    return f"{network_url(project, network)}/constraints:check"


@given(parsers.parse('project "{project}" holds the battery network "{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    client = _client(lifecycle_context)
    create_project(client, project)
    created = create_network(client, project, network, "pypsa")
    assert created.status_code == 201, created.text
    for response in add_components(client, BATTERY_COMPONENTS, project, network):
        assert response.status_code == 201, response.text


@given(
    parsers.parse(
        'the network holds an inactive extendable generator "{name}" with carrier "{carrier}"'
    )
)
def _(lifecycle_context: LifecycleContext, name: str, carrier: str) -> None:
    body = {
        "component_type": "Generator",
        "name": name,
        "bus": "zone_1",
        "carrier": carrier,
        "p_nom_extendable": True,
        "active": False,
    }
    for response in add_components(_client(lifecycle_context), (body,)):
        assert response.status_code == 201, response.text


@when(
    parsers.re(
        r"the constraints (?P<constraints>\[.*\]) are checked against "
        r'(?:the network|network "(?P<network>[^"]+)" of "(?P<project>[^"]+)")$'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    constraints: str,
    network: str | None,
    project: str | None,
) -> None:
    lifecycle_context.response = post(
        _client(lifecycle_context),
        _check_url(project or "acme", network or "baseline"),
        {"constraints": json.loads(constraints)},
    )


@when(
    parsers.parse(
        'the timesteps of the network are replaced with {count:d} hourly timesteps from "{day}"'
    )
)
def _(lifecycle_context: LifecycleContext, count: int, day: str) -> None:
    first = datetime.fromisoformat(day)
    labels = [(first + timedelta(hours=hour)).strftime("%Y-%m-%d %H:%M") for hour in range(count)]
    replaced = put(_client(lifecycle_context), f"{network_url()}/timesteps", {"timesteps": labels})
    assert replaced.status_code == 200, replaced.text


@when(
    parsers.re(
        r"the timesteps of the network are (?P<count>\d+) "
        r"(?:hourly timesteps|timesteps of (?P<minutes>\d+) minutes) from each of "
        r"(?P<starts>\[.*\]), weighted (?P<weights>\[.*\])"
    )
)
def _(
    lifecycle_context: LifecycleContext, count: str, minutes: str | None, starts: str, weights: str
) -> None:
    """One run of timesteps from each start, each timestep of a run with that run's
    weighting."""
    step = timedelta(minutes=int(minutes or 60))
    labels: list[str] = []
    weightings: list[float] = []
    for start, weight in zip(json.loads(starts), json.loads(weights), strict=True):
        first = datetime.fromisoformat(start)
        labels += [
            (first + position * step).strftime("%Y-%m-%d %H:%M") for position in range(int(count))
        ]
        weightings += [weight] * int(count)
    body = {"timesteps": labels, "snapshot_weightings": {"generators": weightings}}
    replaced = put(_client(lifecycle_context), f"{network_url()}/timesteps", body)
    assert replaced.status_code == 200, replaced.text


@then(parsers.re(r"the check's warnings are (?P<warnings>\[.*\])"))
def _(lifecycle_context: LifecycleContext, warnings: str) -> None:
    problems = _body(lifecycle_context)["constraints"][0]["problems"]
    assert [found["severity"] for found in problems] == ["warning"] * len(problems), problems
    assert [found["message"] for found in problems] == json.loads(warnings), problems


@then("the slice answers the warnings")
def _(lifecycle_context: LifecycleContext, docstring: str) -> None:
    assert _body(lifecycle_context)["warnings"] == json.loads(docstring)


@then("the check reports")
def _(lifecycle_context: LifecycleContext, docstring: str) -> None:
    body = _body(lifecycle_context)
    assert body == json.loads(docstring), body


@then(parsers.parse('the check warns "{message}" from {position:d} to {end:d}'))
def _(lifecycle_context: LifecycleContext, message: str, position: int, end: int) -> None:
    problems = _body(lifecycle_context)["constraints"][0]["problems"]
    expected = {"severity": "warning", "message": message, "position": position, "end": end}
    assert problems == [expected], problems


@then(
    parsers.parse(
        "the check finds no problem and counts {variables:d} variables and {constants:d} constants"
    )
)
def _(lifecycle_context: LifecycleContext, variables: int, constants: int) -> None:
    checked = _body(lifecycle_context)["constraints"][0]
    assert checked["problems"] == [], checked
    counts = [(each["variables"], each["constants"]) for each in checked["quantities"]]
    assert counts == [(variables, constants)], checked


@then("the check finds no problem")
def _(lifecycle_context: LifecycleContext) -> None:
    checked = _body(lifecycle_context)["constraints"][0]
    assert checked["problems"] == [], checked


@then(parsers.parse('the check refuses "{message}" from {position:d} to {end:d}'))
def _(lifecycle_context: LifecycleContext, message: str, position: int, end: int) -> None:
    problems = _body(lifecycle_context)["constraints"][0]["problems"]
    expected = {"severity": "error", "message": message, "position": position, "end": end}
    assert problems == [expected], problems
