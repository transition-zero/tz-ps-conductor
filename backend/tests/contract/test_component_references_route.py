from __future__ import annotations

from contextlib import ExitStack
from typing import Any

from fastapi.testclient import TestClient
from tz_ps_models import ComponentModel, NetworkKey, NetworkModel

from tests.support.api_client import (
    NETWORK,
    PROJECT,
    build_client,
    components_url,
    create_project,
    delete,
    get,
    network_url,
    post,
    store_dispatch_network,
)
from tz_ps_conductor.dependencies import get_warehouse

_ORPHAN_BUS = "Generator.orphan.bus"


def _add_dangling_generator() -> None:
    # No route saves a required reference that names nothing, so it goes to the
    # warehouse directly.
    networks = get_warehouse().networks
    key = NetworkKey(project=PROJECT, name=NETWORK)
    held = networks.get_version(key)
    model = held.network
    orphan = model.framework.build_component(
        {"component_type": "Generator", "name": "orphan", "bus": "nowhere"}
    )
    model.set_components([*model.components, orphan])
    networks.update(key, model, "dangling", parent_version_id=held.version.version_id)


def _read_version_id(client: TestClient) -> str:
    version_id: str = get(client, network_url()).json()["version_id"]
    return version_id


def _assert_refused_at_orphan(body: Any) -> None:
    assert body["type"] == "/problems/invalid-network-values", body
    assert [error["location"] for error in body["errors"]] == [_ORPHAN_BUS], body


def test_a_write_unrelated_to_a_dangling_required_reference_is_refused_at_it() -> None:
    with ExitStack() as stack:
        # Arrange
        client = build_client(stack)
        store_dispatch_network(client)
        _add_dangling_generator()

        # Act
        response = post(
            client, components_url("carriers"), {"component_type": "Carrier", "name": "wind"}
        )

        # Assert
        assert response.status_code == 422, response.text
        _assert_refused_at_orphan(response.json())


def test_a_delete_in_a_network_holding_a_dangling_required_reference_is_refused() -> None:
    with ExitStack() as stack:
        # Arrange
        client = build_client(stack)
        store_dispatch_network(client)
        _add_dangling_generator()
        before = _read_version_id(client)

        # Act
        response = delete(client, components_url("loads/demand"))

        # Assert
        assert response.status_code == 422, response.text
        _assert_refused_at_orphan(response.json())
        assert _read_version_id(client) == before


def test_the_referrers_of_a_network_on_an_unregistered_framework_are_refused() -> None:
    with ExitStack() as stack:
        # Arrange
        client = build_client(stack)
        create_project(client)
        stored = NetworkModel(name=NETWORK, project_name=PROJECT, framework_name="nobody")
        # set_components, because adding one refuses a type the framework does not
        # declare, which an imported or older document can still hold.
        stored.set_components([ComponentModel(component_type="Bus", name="c0")])
        get_warehouse().networks.add(stored, "create network")

        # Act
        response = get(client, f"{network_url()}/components:referrers?type=buses&name=c0")

        # Assert
        assert response.status_code == 422, response.text
        assert response.json()["type"] == "/problems/unknown-framework", response.text
