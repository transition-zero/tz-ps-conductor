from __future__ import annotations

import json
from collections.abc import Callable, Iterator
from contextlib import ExitStack
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.network_warehouse import (
    PostgresqlNetworkWarehouse,
)

from tests.support.api_client import (
    JSON_MEDIA_TYPE,
    add_components,
    build_client_on,
    components_url,
    create_network,
    create_project,
    get,
    network_url,
    patch_bytes,
    post,
)
from tz_ps_conductor import Project

# 600 timesteps is past the 512 values a stored version keeps in its document, so the
# series here are held apart from it.
_TIMESTEP_COUNT = 600


def _update_gas(client: TestClient, patch: dict[str, Any]) -> Response:
    operation = {"op": "update", "type": "generators", "name": "gas", "body": patch}
    return post(client, f"{network_url()}/components:batch", {"operations": [operation]})


def _change_gas(client: TestClient) -> Response:
    return _update_gas(client, {"p_nom": 120.0})


def _rename_gas(client: TestClient) -> Response:
    return _update_gas(client, {"name": "gas2"})


def _add_a_generator(client: TestClient) -> Response:
    body = {"component_type": "Generator", "name": "solar", "bus": "zone_1"}
    return post(client, components_url("generators"), body)


def _delete_wind(client: TestClient) -> Response:
    response: Response = client.delete(components_url("generators/wind"))
    return response


def _send_a_batch(client: TestClient) -> Response:
    """Deletes gas and adds it again, so the new gas holds none of the old one's series."""
    operations = [
        {"op": "update", "type": "generators", "name": "wind", "body": {"p_nom": 60.0}},
        {"op": "delete", "type": "generators", "name": "gas"},
        {"op": "create", "type": "generators", "name": "gas", "body": {"bus": "zone_2"}},
    ]
    return post(client, f"{network_url()}/components:batch", {"operations": operations})


def _change_the_description(client: TestClient) -> Response:
    response: Response = client.patch(
        network_url(),
        content=b'{"description": "a new grid"}',
        headers={"Content-Type": "application/merge-patch+json"},
    )
    return response


def _submit_a_run(client: TestClient) -> Response:
    return post(client, f"{network_url()}/runs", {})


_WRITES: dict[str, tuple[Callable[[TestClient], Response], int]] = {
    "a change to generator gas": (_change_gas, 200),
    "a new generator": (_add_a_generator, 201),
    "a delete of generator wind": (_delete_wind, 200),
    "a rename of generator gas": (_rename_gas, 200),
    "a batch of edits": (_send_a_batch, 200),
    "a change of the description": (_change_the_description, 200),
    "a run": (_submit_a_run, 202),
}

_SERIES_LEFT = {
    "a change to generator gas": {
        "generators/gas/p_max_pu",
        "generators/wind/p_max_pu",
        "loads/demand/p_set",
    },
    "a delete of generator wind": {"generators/gas/p_max_pu", "loads/demand/p_set"},
    "a rename of generator gas": {
        "generators/gas2/p_max_pu",
        "generators/wind/p_max_pu",
        "loads/demand/p_set",
    },
    "a batch of edits": {"generators/wind/p_max_pu", "loads/demand/p_set"},
}


@pytest.fixture(params=["versioned", "unversioned"])
def backend_client(
    request: pytest.FixtureRequest,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
) -> Iterator[TestClient]:
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend[request.param])
        _write_network(client)
        yield client


def _write_network(client: TestClient) -> None:
    """A long series on generators "gas" and "wind" and load "demand"."""
    create_project(client)
    create_network(client, timesteps=[f"t{index}" for index in range(_TIMESTEP_COUNT)])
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
    for response in add_components(client, bodies):
        assert response.status_code == 201, response.text
    series = {
        "generators": {
            "p_max_pu": {"gas": [0.5] * _TIMESTEP_COUNT, "wind": [0.25] * _TIMESTEP_COUNT}
        },
        "loads": {"p_set": {"demand": [80.0] * _TIMESTEP_COUNT}},
    }
    response = patch_bytes(
        client, f"{network_url()}/series", json.dumps(series).encode("utf-8"), JSON_MEDIA_TYPE
    )
    assert response.status_code == 200, response.text


def _refuse(*args: object, **kwargs: object) -> Any:
    raise AssertionError("this write must load no whole network")


@pytest.mark.parametrize("write", list(_WRITES))
def test_a_write_loads_no_whole_network_on_each_warehouse_kind(
    backend_client: TestClient, monkeypatch: pytest.MonkeyPatch, write: str
) -> None:
    # Arrange
    send, status = _WRITES[write]
    monkeypatch.setattr(Project, "get_network", _refuse)
    for warehouse in (GitJsonNetworkWarehouse, JsonNetworkWarehouse, PostgresqlNetworkWarehouse):
        monkeypatch.setattr(warehouse, "get_version", _refuse)

    # Act
    response = send(backend_client)

    # Assert
    assert response.status_code == status, response.text


@pytest.mark.parametrize("write", list(_SERIES_LEFT))
def test_a_write_leaves_the_input_series_on_each_warehouse_kind(
    backend_client: TestClient, write: str
) -> None:
    # Arrange
    send, status = _WRITES[write]

    # Act
    response = send(backend_client)

    # Assert
    assert response.status_code == status, response.text
    index = get(backend_client, f"{network_url()}/series:index")
    assert index.status_code == 200, index.text
    held = {
        f"{url_token}/{name}/{attribute}"
        for url_token, attributes in index.json()["series"].items()
        for attribute, lengths in attributes.items()
        for name in lengths
    }
    assert held == _SERIES_LEFT[write]
