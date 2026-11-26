from __future__ import annotations

from collections.abc import Iterator
from contextlib import ExitStack
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from tz_ps_models import ComponentType, NetworkKey

from tests.acceptance.dsl.templates import SINGLE_SNAPSHOT_DISPATCH
from tests.support.api_client import (
    NETWORK,
    PROJECT,
    add_components,
    build_client,
    build_client_on,
    build_component_bodies,
    create_network,
    create_project,
    get,
    network_url,
    poll_until_terminal,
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


_CAP = {"name": "cap", "expression": "sum(Generator.p_nom) <= 500"}
_DISPATCH_CAP = {"name": "cap", "expression": "sum(Generator.p) <= 500"}


@pytest.fixture
def unversioned_client(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield build_client_on(stack, monkeypatch, storage_by_backend["unversioned"])


def _create_dispatch(client: TestClient) -> None:
    assert create_project(client).status_code == 201
    created = create_network(client, timesteps=["t0", "t1"])
    assert created.status_code == 201, created.text
    added = add_components(client, build_component_bodies(SINGLE_SNAPSHOT_DISPATCH))
    assert all(response.status_code == 201 for response in added), [
        response.text for response in added
    ]
    written = put(client, f"{network_url()}/series/loads/p_set/demand", {"values": [30.0, 20.0]})
    assert written.status_code == 200, written.text


def _write_constraints(
    client: TestClient, constraints: list[dict[str, str]], headers: dict[str, str] | None = None
) -> httpx.Response:
    response: httpx.Response = client.put(
        f"{network_url()}/constraints", json={"constraints": constraints}, headers=headers or {}
    )
    return response


def _solve(client: TestClient) -> dict[str, Any]:
    submitted = post(client, f"{network_url()}/runs")
    assert submitted.status_code == 202, submitted.text
    finished: dict[str, Any] = poll_until_terminal(client, submitted.json()["id"]).json()
    assert finished["status"] == "succeeded", finished
    return finished


def test_the_constraints_already_held_write_nothing_on_an_unversioned_warehouse(
    unversioned_client: TestClient,
) -> None:
    # Arrange
    _create_dispatch(unversioned_client)
    held = _write_constraints(unversioned_client, [_CAP]).json()["version_id"]

    # Act
    response = _write_constraints(unversioned_client, [{**_CAP, "description": ""}])

    # Assert
    assert response.status_code == 200, response.text
    assert response.json()["version_id"] == held
    assert response.headers["ETag"] == f'"{held}"'
    assert _read_version(unversioned_client) == held


def test_a_constraints_write_with_a_stale_if_match_is_412_on_an_unversioned_warehouse(
    unversioned_client: TestClient,
) -> None:
    # Arrange
    _create_dispatch(unversioned_client)
    read = f'"{_read_version(unversioned_client)}"'
    assert _write_constraints(unversioned_client, [_CAP], {"If-Match": read}).status_code == 200

    # Act
    response = _write_constraints(
        unversioned_client,
        [{"name": "second", "expression": "sum(Generator.p_nom) <= 6"}],
        {"If-Match": read},
    )

    # Assert
    assert response.status_code == 412, response.text
    assert response.json()["type"] == "/problems/precondition-failed"
    held = get(unversioned_client, network_url()).json()["constraints"]
    assert [constraint["name"] for constraint in held] == ["cap"]


def test_a_change_of_the_constraints_drops_the_results_on_an_unversioned_warehouse(
    unversioned_client: TestClient,
) -> None:
    # Arrange
    _create_dispatch(unversioned_client)
    _solve(unversioned_client)

    # Act
    response = _write_constraints(unversioned_client, [_CAP])

    # Assert
    assert response.status_code == 200, response.text
    network = get(unversioned_client, network_url()).json()
    assert (network["status"], network["metadata"]) == ("not_run", {}), network


def test_the_version_a_run_authors_keeps_the_constraints_on_an_unversioned_warehouse(
    unversioned_client: TestClient,
) -> None:
    # Arrange
    _create_dispatch(unversioned_client)
    assert _write_constraints(unversioned_client, [_DISPATCH_CAP]).status_code == 200

    # Act
    run = _solve(unversioned_client)

    # Assert
    authored = get(unversioned_client, f"{network_url()}?version={run['output_version_id']}").json()
    assert authored["status"] == "succeeded", authored
    assert authored["constraints"] == [{**_DISPATCH_CAP, "description": ""}], authored
