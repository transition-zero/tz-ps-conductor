from __future__ import annotations

from contextlib import ExitStack

import httpx
import pytest
from fastapi.testclient import TestClient
from tz_ps_models import ComponentType, NetworkKey

from tests.support.api_client import (
    NETWORK,
    PROJECT,
    add_components,
    build_client,
    create_network,
    create_project,
    get,
    network_url,
    post,
    put,
)
from tests.support.stub_frameworks import DeclaringFramework, install_framework
from tz_ps_conductor.dependencies import get_warehouse

_STUB = "plain-fw"


def _install_plain_framework(monkeypatch: pytest.MonkeyPatch) -> None:
    bus = ComponentType(name="Bus", url_token="buses", framework_name=_STUB)
    install_framework(monkeypatch, DeclaringFramework(_STUB, (bus,)))


def _read_version(client: TestClient) -> str:
    response = get(client, network_url())
    assert response.status_code == 200, response.text
    return str(response.json()["version_id"])


def _create_plain_network(client: TestClient) -> None:
    assert create_project(client).status_code == 201
    created = create_network(client, framework=_STUB)
    assert created.status_code == 201, created.text


def test_a_framework_that_takes_no_constraints_says_so(monkeypatch: pytest.MonkeyPatch) -> None:
    # Arrange
    _install_plain_framework(monkeypatch)

    with ExitStack() as stack:
        client = build_client(stack)

        # Act
        response = get(client, f"/api/frameworks/{_STUB}")

    # Assert
    assert response.status_code == 200, response.text
    assert response.json()["supports_constraints"] is False


def test_a_framework_that_takes_no_constraints_publishes_an_empty_vocabulary(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    _install_plain_framework(monkeypatch)

    with ExitStack() as stack:
        client = build_client(stack)

        # Act
        response = get(client, f"/api/frameworks/{_STUB}/constraint-vocabulary")

    # Assert
    assert response.status_code == 200, response.text
    assert response.json() == {"quantities": [], "filter_keys": [], "measure_keys": []}


def test_constraints_on_a_framework_that_takes_none_are_422_constraints_not_supported(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    _install_plain_framework(monkeypatch)

    with ExitStack() as stack:
        client = build_client(stack)
        _create_plain_network(client)
        before = _read_version(client)

        # Act
        response = put(
            client,
            f"{network_url()}/constraints",
            {"constraints": [{"name": "cap", "expression": "sum(X.x) <= 5"}]},
        )

        # Assert
        assert response.status_code == 422, response.text
        problem = response.json()
        assert problem["type"] == "/problems/constraints-not-supported"
        assert _STUB in problem["detail"]
        assert _read_version(client) == before


def test_a_check_on_a_framework_that_takes_no_constraints_is_422_constraints_not_supported(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    _install_plain_framework(monkeypatch)

    with ExitStack() as stack:
        client = build_client(stack)
        _create_plain_network(client)

        # Act
        response = post(
            client,
            f"{network_url()}/constraints:check",
            {"constraints": [{"name": "cap", "expression": "sum(X.x) <= 5"}]},
        )

    # Assert
    assert response.status_code == 422, response.text
    assert response.json()["type"] == "/problems/constraints-not-supported"


def _add_link_to_nowhere() -> None:
    # No route saves a required reference that names nothing, so it goes to the
    # warehouse directly.
    networks = get_warehouse().networks
    key = NetworkKey(project=PROJECT, name=NETWORK)
    held = networks.get_version(key)
    model = held.network
    orphan = model.framework.build_component(
        {"component_type": "Link", "name": "orphan", "bus0": "nowhere", "bus1": "zone_2"}
    )
    model.set_components([*model.components, orphan])
    networks.update(key, model, "dangling", parent_version_id=held.version.version_id)


@pytest.mark.parametrize(
    ("expression", "position", "end"),
    [("Link.bus0.v_nom >= 1", 5, 9), ("Link[bus.v_nom >= 1].p_nom <= 5", 5, 19)],
    ids=["a step in a value through bus0", "a step in a filter through bus"],
)
def test_a_check_refuses_a_link_whose_bus_names_nothing_the_network_holds(
    expression: str, position: int, end: int
) -> None:
    with ExitStack() as stack:
        # Arrange
        client = build_client(stack)
        assert create_project(client).status_code == 201
        assert create_network(client).status_code == 201
        added = add_components(client, ({"component_type": "Bus", "name": "zone_2"},))
        assert all(response.status_code == 201 for response in added)
        _add_link_to_nowhere()

        # Act
        response = post(
            client,
            f"{network_url()}/constraints:check",
            {"constraints": [{"name": "c", "expression": expression}]},
        )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    (checked,) = response.json()["constraints"]
    assert checked["problems"] == [
        {
            "severity": "error",
            "message": "Link `orphan` names bus0 `nowhere`, which the network does not hold.",
            "position": position,
            "end": end,
        }
    ]
