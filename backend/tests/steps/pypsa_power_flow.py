from __future__ import annotations

import json
from typing import Any

from pytest_bdd import given, parsers, then

from tests.steps.api_client import (
    add_components,
    create_network,
    create_project,
    get,
    network_url,
    patch,
)
from tests.steps.api_lifecycle import LifecycleContext, _body, _client

_TIMESTEPS = ("t0", "t1", "t2")

_CARRIED = 50.0

_BEYOND_THE_LINE = 5000.0
"""A load the line cannot carry at any voltage, so Newton-Raphson finds no solution."""


def _build_grid() -> tuple[dict[str, Any], ...]:
    return (
        {"component_type": "Bus", "name": "b0", "v_nom": 110.0},
        {"component_type": "Bus", "name": "b1", "v_nom": 110.0},
        {
            "component_type": "Line",
            "name": "l",
            "bus0": "b0",
            "bus1": "b1",
            "x": 10.0,
            "r": 1.0,
            "s_nom": 100.0,
        },
        {"component_type": "Generator", "name": "slack", "bus": "b0", "p_nom": 10000.0},
        {"component_type": "Load", "name": "demand", "bus": "b1"},
    )


def _store_grid(context: LifecycleContext, project: str, network: str, demand: list[float]) -> None:
    client = _client(context)
    create_project(client, project)
    create_network(client, project, network, timesteps=_TIMESTEPS)
    responses = add_components(client, _build_grid(), project, network)
    series = {"loads": {"p_set": {"demand": demand}}}
    responses.append(patch(client, f"{network_url(project, network)}/series", series))
    assert [response.status_code < 300 for response in responses] == [True] * len(responses), [
        response.json() for response in responses
    ]


@given(
    parsers.parse(
        'project "{project}" holds network "{network}" whose load the line carries at every '
        "timestep"
    )
)
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    _store_grid(lifecycle_context, project, network, [_CARRIED] * len(_TIMESTEPS))


@given(
    parsers.parse(
        'project "{project}" holds network "{network}" whose load the line cannot carry at '
        'timestep "{timestep}"'
    )
)
def _(lifecycle_context: LifecycleContext, project: str, network: str, timestep: str) -> None:
    demand = [_BEYOND_THE_LINE if label == timestep else _CARRIED for label in _TIMESTEPS]
    _store_grid(lifecycle_context, project, network, demand)


@given(
    parsers.parse(
        'project "{project}" holds network "{network}" whose load the line carries at no timestep'
    )
)
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    _store_grid(lifecycle_context, project, network, [_BEYOND_THE_LINE] * len(_TIMESTEPS))


@then("the run reports no warnings")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["warnings"] == [], _body(lifecycle_context)


@then(parsers.parse('the run reports one "{type}" warning naming "{timestep}"'))
def _(lifecycle_context: LifecycleContext, type: str, timestep: str) -> None:
    (warning,) = _body(lifecycle_context)["warnings"]
    assert warning["type"] == type, warning
    assert timestep in warning["detail"], warning


@then(parsers.parse('the run is listed with one "{type}" warning'))
def _(lifecycle_context: LifecycleContext, type: str) -> None:
    listed = get(_client(lifecycle_context), "/api/runs").json()["items"]
    [run] = [run for run in listed if run["id"] == lifecycle_context.run_id]
    assert [warning["type"] for warning in run["warnings"]] == [type], json.dumps(run)


@then(parsers.parse('the log holds a {source} line containing "{fragment}"'))
def _(lifecycle_context: LifecycleContext, source: str, fragment: str) -> None:
    lines = _body(lifecycle_context)["lines"]
    assert any(line["source"] == source and fragment in line["text"] for line in lines), lines


@then(parsers.parse('the log holds {count:d} {source} lines containing "{fragment}"'))
def _(lifecycle_context: LifecycleContext, count: int, source: str, fragment: str) -> None:
    lines = _body(lifecycle_context)["lines"]
    matching = [line for line in lines if line["source"] == source and fragment in line["text"]]
    assert len(matching) == count, lines
