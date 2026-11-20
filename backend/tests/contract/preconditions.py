from __future__ import annotations

import json
from collections.abc import Iterator
from contextlib import ExitStack
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from tz_ps_models import NetworkKey

from tests.support.api_client import (
    JSON_MEDIA_TYPE,
    NETWORK,
    PROJECT,
    SNAPSHOTS,
    add_dispatch_components,
    build_client,
    build_client_on,
    components_url,
    create_network,
    create_project,
    get,
    network_url,
    store_dispatch_network,
)
from tz_ps_conductor.dependencies import get_warehouse

_PROBLEM_JSON = "application/problem+json"


@pytest.fixture(params=["versioned", "unversioned"])
def backend_client(
    request: pytest.FixtureRequest,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
) -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield build_client_on(stack, monkeypatch, storage_by_backend[request.param])


@pytest.fixture
def versioned_client(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield build_client_on(stack, monkeypatch, storage_by_backend["versioned"])


@pytest.fixture
def client() -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield build_client(stack)


def _quote(version_id: str) -> str:
    return f'"{version_id}"'


def _read_version_id(client: TestClient) -> str:
    response = get(client, network_url())
    assert response.status_code == 200, response.text
    version_id: str = response.json()["version_id"]
    return version_id


def _create_empty_network(client: TestClient) -> None:
    assert create_project(client).status_code == 201
    assert create_network(client).status_code == 201


def _post_bus(client: TestClient, name: str, if_match: str) -> Response:
    response: Response = client.post(
        components_url("buses"),
        json={"component_type": "Bus", "name": name},
        headers={"If-Match": if_match},
    )
    return response


def _patch_demand(client: TestClient, values: list[float], if_match: str) -> Response:
    response: Response = client.patch(
        f"{network_url()}/series",
        content=json.dumps({"loads": {"p_set": {"demand": values}}}).encode("utf-8"),
        headers={"Content-Type": JSON_MEDIA_TYPE, "If-Match": if_match},
    )
    return response


def _submit_run(client: TestClient, if_match: str) -> Response:
    response: Response = client.post(f"{network_url()}/runs", headers={"If-Match": if_match})
    return response


def _assert_problem(response: Response, status: int, slug: str) -> dict[str, Any]:
    assert response.status_code == status, response.text
    assert response.headers["content-type"] == _PROBLEM_JSON
    problem: dict[str, Any] = response.json()
    assert problem["type"] == f"/problems/{slug}", problem
    return problem


def test_a_second_component_write_with_the_same_if_match_is_refused(
    backend_client: TestClient,
) -> None:
    # Arrange
    _create_empty_network(backend_client)
    read = _read_version_id(backend_client)
    first = _post_bus(backend_client, "zone_1", _quote(read))

    # Act
    second = _post_bus(backend_client, "zone_2", _quote(read))

    # Assert
    assert first.status_code == 201, first.text
    assert first.headers["ETag"] == _quote(_read_version_id(backend_client))
    _assert_problem(second, 412, "precondition-failed")
    listed = get(backend_client, components_url("buses")).json()["items"]
    assert [(bus["name"], bus["component_type"]) for bus in listed] == [("zone_1", "Bus")]


def test_a_write_whose_if_match_names_the_version_just_read_lands(
    backend_client: TestClient,
) -> None:
    # Arrange
    _create_empty_network(backend_client)
    first = _post_bus(backend_client, "zone_1", _quote(_read_version_id(backend_client)))

    # Act
    second = _post_bus(backend_client, "zone_2", _quote(_read_version_id(backend_client)))

    # Assert
    assert first.status_code == 201, first.text
    assert second.status_code == 201, second.text


def test_a_second_series_change_with_the_same_if_match_is_refused(
    backend_client: TestClient,
) -> None:
    # Arrange
    assert create_project(backend_client).status_code == 201
    assert create_network(backend_client, timesteps=SNAPSHOTS).status_code == 201
    add_dispatch_components(backend_client)
    read = _read_version_id(backend_client)
    first = _patch_demand(backend_client, [30.0, 20.0], _quote(read))

    # Act
    second = _patch_demand(backend_client, [10.0, 10.0], _quote(read))

    # Assert
    assert first.status_code == 200, first.text
    assert first.headers["ETag"] == _quote(first.json()["version_id"])
    _assert_problem(second, 412, "precondition-failed")


def test_a_network_carries_its_version_as_an_etag(backend_client: TestClient) -> None:
    # Arrange
    assert create_project(backend_client).status_code == 201

    # Act
    created = create_network(backend_client)
    fetched = get(backend_client, network_url())

    # Assert
    assert created.status_code == 201, created.text
    assert created.headers["ETag"] == _quote(created.json()["version_id"])
    assert fetched.status_code == 200, fetched.text
    assert fetched.headers["ETag"] == _quote(fetched.json()["version_id"])


def test_a_write_naming_a_version_another_save_displaced_is_refused(
    versioned_client: TestClient,
) -> None:
    # Arrange
    store_dispatch_network(versioned_client)
    # No route saves from an earlier version, so the save is written below HTTP. Git makes
    # it current, which leaves the version it displaced with no child.
    networks = get_warehouse().networks
    key = NetworkKey(project=PROJECT, name=NETWORK)
    displaced = networks.get_record(key).version
    assert displaced.parent_version_id is not None
    parent = networks.get_version(key, version_id=displaced.parent_version_id)
    networks.update(key, parent.network, "branch", parent_version_id=parent.version.version_id)

    # Act
    response = _post_bus(versioned_client, "zone_2", _quote(displaced.version_id))

    # Assert
    _assert_problem(response, 412, "precondition-failed")


@pytest.mark.parametrize("value", ["unquoted", 'W/"weak"', "*", '"one", "two"', '"@latest"'])
def test_an_if_match_that_is_not_one_strong_entity_tag_is_refused(
    client: TestClient, value: str
) -> None:
    # Arrange
    _create_empty_network(client)

    # Act
    response = _post_bus(client, "zone_1", value)

    # Assert
    problem = _assert_problem(response, 422, "validation-failed")
    assert [error["location"] for error in problem["errors"]] == ["header.if-match"]


def test_a_run_whose_if_match_names_a_displaced_version_queues_nothing(
    client: TestClient,
) -> None:
    # Arrange
    store_dispatch_network(client)
    read = _read_version_id(client)
    assert _post_bus(client, "zone_2", _quote(read)).status_code == 201

    # Act
    response = _submit_run(client, _quote(read))

    # Assert
    _assert_problem(response, 412, "precondition-failed")
    runs = get(client, "/api/runs").json()
    assert (runs["total"], runs["limit"], runs["offset"]) == (0, 50, 0)


def test_a_run_whose_if_match_names_the_current_version_solves_that_version(
    client: TestClient,
) -> None:
    # Arrange
    store_dispatch_network(client)
    read = _read_version_id(client)

    # Act
    response = _submit_run(client, _quote(read))

    # Assert
    assert response.status_code == 202, response.text
    assert response.json()["network"]["version_id"] == read
