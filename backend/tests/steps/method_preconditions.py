from __future__ import annotations

import json
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_models import HAS_RESULTS, Framework, RunMethod

from tests.steps.api_client import (
    JSON_MEDIA_TYPE,
    add_components,
    components_url,
    create_network,
    create_project,
    get,
    network_url,
    patch_bytes,
    post,
)
from tests.steps.api_lifecycle import LifecycleContext, _body, _client


@given(
    parsers.parse('framework "{framework}" also declares method "{method}", which needs results')
)
def _(monkeypatch: pytest.MonkeyPatch, framework: str, method: str) -> None:
    installed = Framework.get(framework)
    declared = installed.methods
    needing_results = RunMethod(
        name=method,
        label=method.title(),
        description="Starts from the results of the version it runs on.",
        preconditions=(HAS_RESULTS,),
        options=declared[0].options,
    )
    monkeypatch.setattr(
        type(installed), "methods", property(lambda _self: (*declared, needing_results))
    )


@when(parsers.parse('the methods of network "{network}" of "{project}" are read'))
def _(lifecycle_context: LifecycleContext, network: str, project: str) -> None:
    lifecycle_context.response = get(
        _client(lifecycle_context), f"{network_url(project, network)}/methods"
    )


def _find_network_method(context: LifecycleContext, name: str) -> dict[str, Any]:
    matching = [method for method in _body(context)["items"] if method["name"] == name]
    assert len(matching) == 1, _body(context)
    found: dict[str, Any] = matching[0]
    return found


@then(parsers.parse('the problem names method "{method}" and reason "{reason}"'))
def _(lifecycle_context: LifecycleContext, method: str, reason: str) -> None:
    body = _body(lifecycle_context)
    assert (body.get("method"), body.get("reason")) == (method, reason), body


@then("the methods name the network's latest version")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.response is not None
    url = lifecycle_context.response.request.url.path.removesuffix("/methods")
    latest = get(_client(lifecycle_context), url).json()["version_id"]
    assert _body(lifecycle_context)["version_id"] == latest
    assert lifecycle_context.response.headers["ETag"] == f'"{latest}"'


@then(parsers.parse('network method "{name}" can run'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    method = _find_network_method(lifecycle_context, name)
    assert (method["is_available"], method["reason"]) == (True, None), method
    assert method["detail"], method


@then(parsers.parse('network method "{name}" cannot run, for reason "{reason}"'))
def _(lifecycle_context: LifecycleContext, name: str, reason: str) -> None:
    method = _find_network_method(lifecycle_context, name)
    assert (method["is_available"], method["reason"]) == (False, reason), method
    assert method["detail"], method


@when(
    parsers.parse(
        'generator "{generator}" with a p_set of {p_set:g} is added to "{project}"/"{network}"'
    )
)
def _(
    lifecycle_context: LifecycleContext, generator: str, p_set: float, project: str, network: str
) -> None:
    body = {
        "component_type": "Generator",
        "name": generator,
        "bus": "zone_1",
        "p_nom": 100.0,
        "p_set": p_set,
    }
    response = post(
        _client(lifecycle_context), components_url("generators", project, network), body
    )
    assert response.status_code == 201, response.text


@then(parsers.parse('network method "{name}" warns "{warning}"'))
def _(lifecycle_context: LifecycleContext, name: str, warning: str) -> None:
    method = _find_network_method(lifecycle_context, name)
    assert [held["type"] for held in method["warnings"]] == [warning], method
    assert all(held["detail"] for held in method["warnings"]), method


@then(parsers.parse('network method "{name}" carries no warning'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    method = _find_network_method(lifecycle_context, name)
    assert method["warnings"] == [], method


_LONG_SERIES_TIMESTEPS = 600


@given(
    parsers.parse(
        'project "{project}" holds network "{network}" whose generator holds a long p_set series'
    )
)
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    client = _client(lifecycle_context)
    create_project(client, project)
    create_network(
        client,
        project,
        network,
        timesteps=[f"t{index}" for index in range(_LONG_SERIES_TIMESTEPS)],
    )
    bodies = (
        {"component_type": "Bus", "name": "zone_1"},
        {"component_type": "Generator", "name": "gas", "bus": "zone_1", "p_nom": 100.0},
    )
    for response in add_components(client, bodies, project, network):
        assert response.status_code == 201, response.text
    series = {"generators": {"p_set": {"gas": [25.0] * _LONG_SERIES_TIMESTEPS}}}
    response = patch_bytes(
        client,
        f"{network_url(project, network)}/series",
        json.dumps(series).encode("utf-8"),
        JSON_MEDIA_TYPE,
    )
    assert response.status_code == 200, response.text
