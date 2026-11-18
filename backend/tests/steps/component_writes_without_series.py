from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

import pytest
from httpx import Response
from pytest_bdd import given, parsers, then, when
from starlette.testclient import TestClient
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.network_warehouse import (
    PostgresqlNetworkWarehouse,
)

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
from tests.steps.api_lifecycle import LifecycleContext, _client
from tz_ps_composer import Project

# 600 timesteps is past the 512 values a stored version keeps in its document, so the
# series here are held apart from it.
_TIMESTEP_COUNT = 600


@given(
    parsers.parse(
        'project "{project}" holds network "{network}" with a long series on its generators '
        "and load"
    )
)
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    client = _client(lifecycle_context)
    create_project(client, project)
    create_network(
        client, project, network, timesteps=[f"t{index}" for index in range(_TIMESTEP_COUNT)]
    )
    bodies = (
        {"component_type": "Bus", "name": "zone_1"},
        {"component_type": "Bus", "name": "zone_2", "v_nom": 110.0},
        {
            "component_type": "Generator",
            "name": "gas",
            "bus": "zone_1",
            "p_nom": 100.0,
            "marginal_cost": 50.0,
        },
        {"component_type": "Generator", "name": "wind", "bus": "zone_1", "p_nom_extendable": True},
        {"component_type": "Load", "name": "demand", "bus": "zone_2"},
        {
            "component_type": "Link",
            "name": "ccgt",
            "bus0": "zone_1",
            "bus1": "zone_2",
            "p_nom": 200.0,
            "efficiency": {"0.0": 0.0, "0.5": 0.5, "1.0": 0.6},
        },
    )
    for response in add_components(client, bodies, project, network):
        assert response.status_code == 201, response.text
    series = {
        "generators": {
            "p_max_pu": {"gas": [0.5] * _TIMESTEP_COUNT, "wind": [0.25] * _TIMESTEP_COUNT}
        },
        "loads": {"p_set": {"demand": [80.0] * _TIMESTEP_COUNT}},
    }
    response = patch_bytes(
        client,
        f"{network_url(project, network)}/series",
        json.dumps(series).encode("utf-8"),
        JSON_MEDIA_TYPE,
    )
    assert response.status_code == 200, response.text


def _send_merge_patch(client: TestClient, url: str, body: str) -> Response:
    response: Response = client.patch(
        url, content=body.encode("utf-8"), headers={"Content-Type": "application/merge-patch+json"}
    )
    return response


def _update_gas(client: TestClient, project: str, network: str, patch: dict[str, Any]) -> Response:
    operation = {"op": "update", "type": "generators", "name": "gas", "body": patch}
    url = f"{network_url(project, network)}/components:batch"
    return post(client, url, {"operations": [operation]})


def _change_gas(client: TestClient, project: str, network: str) -> Response:
    return _update_gas(client, project, network, {"p_nom": 120.0})


def _rename_gas(client: TestClient, project: str, network: str) -> Response:
    return _update_gas(client, project, network, {"name": "gas2"})


def _add_a_generator(client: TestClient, project: str, network: str) -> Response:
    body = {"component_type": "Generator", "name": "solar", "bus": "zone_1"}
    return post(client, components_url("generators", project, network), body)


def _delete_wind(client: TestClient, project: str, network: str) -> Response:
    response: Response = client.delete(components_url("generators/wind", project, network))
    return response


def _send_a_batch(client: TestClient, project: str, network: str) -> Response:
    """Deletes gas and adds it again, so the new gas holds none of the old one's series."""
    operations = [
        {"op": "update", "type": "generators", "name": "wind", "body": {"p_nom": 60.0}},
        {"op": "delete", "type": "generators", "name": "gas"},
        {"op": "create", "type": "generators", "name": "gas", "body": {"bus": "zone_2"}},
    ]
    url = f"{network_url(project, network)}/components:batch"
    return post(client, url, {"operations": operations})


def _change_the_description(client: TestClient, project: str, network: str) -> Response:
    url = network_url(project, network)
    return _send_merge_patch(client, url, '{"description": "a new grid"}')


def _submit_a_run(client: TestClient, project: str, network: str) -> Response:
    return post(client, f"{network_url(project, network)}/runs", {})


_WRITES: dict[str, Callable[[TestClient, str, str], Response]] = {
    "a change to generator gas": _change_gas,
    "a new generator": _add_a_generator,
    "a delete of generator wind": _delete_wind,
    "a rename of generator gas": _rename_gas,
    "a batch of edits": _send_a_batch,
    "a change of the description": _change_the_description,
    "a run": _submit_a_run,
}


@when("a full load of a network is refused from here on")
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    def _refuse(*args: object, **kwargs: object) -> Any:
        raise AssertionError("this write must load no whole network")

    monkeypatch.setattr(Project, "get_network", _refuse)
    for warehouse in (GitJsonNetworkWarehouse, JsonNetworkWarehouse, PostgresqlNetworkWarehouse):
        monkeypatch.setattr(warehouse, "get_version", _refuse)


@when(parsers.parse('the write "{write}" is sent to "{project}"/"{network}"'))
def _(lifecycle_context: LifecycleContext, write: str, project: str, network: str) -> None:
    lifecycle_context.response = _WRITES[write](_client(lifecycle_context), project, network)


@then(parsers.parse('the input series of "{project}"/"{network}" are "{series}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str, series: str) -> None:
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.status_code < 300, lifecycle_context.response.text
    response = get(_client(lifecycle_context), f"{network_url(project, network)}/series:index")
    assert response.status_code == 200, response.text
    held = sorted(
        f"{url_token}/{name}/{attribute}"
        for url_token, attributes in response.json()["series"].items()
        for attribute, lengths in attributes.items()
        for name in lengths
    )
    assert held == sorted(entry.strip() for entry in series.split(","))
