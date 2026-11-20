from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Any

from pytest_bdd import given, parsers, then, when

from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.support.api_client import (
    add_components,
    create_network,
    create_project,
    network_url,
    patch_bytes,
    poll_until_terminal,
    post,
)

TWO_BUS_COMPONENTS: tuple[dict[str, Any], ...] = (
    {"component_type": "Bus", "name": "north"},
    {"component_type": "Bus", "name": "south"},
    {
        "component_type": "Generator",
        "name": "gas_north",
        "bus": "north",
        "carrier": "gas",
        "p_nom": 100.0,
        "marginal_cost": 50.0,
    },
    {
        "component_type": "Generator",
        "name": "gas_south",
        "bus": "south",
        "carrier": "gas",
        "p_nom": 100.0,
        "marginal_cost": 60.0,
    },
    {
        "component_type": "Generator",
        "name": "wind_north",
        "bus": "north",
        "carrier": "wind",
        "p_nom": 20.0,
        "marginal_cost": 0.0,
    },
    {"component_type": "Load", "name": "north_load", "bus": "north", "p_set": 30.0},
    {"component_type": "Load", "name": "south_load", "bus": "south", "p_set": 10.0},
    {
        "component_type": "Link",
        "name": "north_south",
        "bus0": "north",
        "bus1": "south",
        "p_nom": 100.0,
        "p_min_pu": -1.0,
    },
)


def _query(context: LifecycleContext, body: dict[str, Any], run_id: str | None = None) -> None:
    url = f"/api/runs/{run_id or context.run_id}/measures:query"
    context.response = post(_client(context), url, body)


def _find_measure(context: LifecycleContext, measure: str) -> dict[str, Any]:
    found: dict[str, Any] = next(
        held for held in _body(context)["measures"] if held["name"] == measure
    )
    return found


def _parse_names(listed: str) -> list[str]:
    return [name.strip() for name in listed.split(",")]


def run_two_bus_network(
    lifecycle_context: LifecycleContext,
    project: str,
    network: str,
    extra_components: Sequence[dict[str, Any]] = (),
    series_change: dict[str, Any] | None = None,
    timesteps: Sequence[str] = ("t0", "t1"),
) -> None:
    client = _client(lifecycle_context)
    create_project(client, project)
    create_network(client, project, network, timesteps=timesteps)
    added = add_components(client, (*TWO_BUS_COMPONENTS, *extra_components), project, network)
    assert all(response.status_code == 201 for response in added), [
        response.json() for response in added
    ]
    if series_change is not None:
        patched = patch_bytes(
            client,
            f"{network_url(project, network)}/series",
            json.dumps(series_change).encode("utf-8"),
            "application/json",
        )
        assert patched.is_success, patched.json()
    lifecycle_context.run_id = post(client, f"{network_url(project, network)}/runs").json()["id"]
    finished = poll_until_terminal(client, lifecycle_context.run_id)
    assert finished.json()["status"] == "succeeded", finished.json()


@given(parsers.parse('a succeeded run of the two-bus network in "{project}"/"{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    run_two_bus_network(lifecycle_context, project, network)


@given(
    parsers.parse(
        "a succeeded run of the two-bus network with the extra components {extra} "
        'in "{project}"/"{network}"'
    )
)
def _(lifecycle_context: LifecycleContext, extra: str, project: str, network: str) -> None:
    run_two_bus_network(lifecycle_context, project, network, json.loads(extra))


@given(
    parsers.parse(
        "a succeeded run of the two-bus network with the series change {series} "
        'and the extra components {extra} in "{project}"/"{network}"'
    )
)
def _(
    lifecycle_context: LifecycleContext, series: str, extra: str, project: str, network: str
) -> None:
    run_two_bus_network(lifecycle_context, project, network, json.loads(extra), json.loads(series))


@when(parsers.parse('the run\'s "{measure}" is queried by "{keys}" where "{key}" is "{value}"'))
def _(lifecycle_context: LifecycleContext, measure: str, keys: str, key: str, value: str) -> None:
    body = {"measures": [measure], "group_by": _parse_names(keys), "filters": {key: [value]}}
    _query(lifecycle_context, body)


@when(parsers.parse('the run\'s "{measure}" is queried by "{keys}" over time'))
def _(lifecycle_context: LifecycleContext, measure: str, keys: str) -> None:
    body = {"measures": [measure], "group_by": _parse_names(keys), "over_time": True}
    _query(lifecycle_context, body)


@when("every measure of the run is queried")
def _(lifecycle_context: LifecycleContext) -> None:
    _query(lifecycle_context, {})


@then(parsers.parse('the measures are "{names}"'))
def _(lifecycle_context: LifecycleContext, names: str) -> None:
    answered = [held["name"] for held in _body(lifecycle_context)["measures"]]
    assert answered == _parse_names(names)


@then("the measures are in these units")
def _(lifecycle_context: LifecycleContext, datatable: list[list[str]]) -> None:
    header, *rows = datatable
    assert header == ["measure", "unit"], header
    answered = [[held["name"], held["unit"]] for held in _body(lifecycle_context)["measures"]]
    assert answered == rows, answered


@then(parsers.parse('the "{measure}" has one group for each of "{values}"'))
def _(lifecycle_context: LifecycleContext, measure: str, values: str) -> None:
    (key,) = _body(lifecycle_context)["group_by"]
    groups = [row["group"][key] for row in _find_measure(lifecycle_context, measure)["rows"]]
    assert groups == _parse_names(values), groups
