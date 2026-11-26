from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import ExitStack
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx import Response

from tests.support.api_client import (
    add_dispatch_components,
    build_client,
    build_client_on,
    components_url,
    create_network,
    create_project,
    delete,
    get,
    network_url,
    networks_url,
    store_dispatch_network,
)


@pytest.fixture
def stack() -> Iterator[ExitStack]:
    with ExitStack() as held:
        yield held


def _read_body(response: Response, status: int = 200) -> Any:
    assert response.status_code == status, response.text
    return response.json()


def _list_network_names(client: TestClient) -> list[str]:
    return [item["name"] for item in _read_body(get(client, networks_url()))["items"]]


def test_a_network_whose_name_needs_encoding_is_reachable_at_its_location(
    stack: ExitStack,
) -> None:
    # Arrange
    client = build_client(stack)
    create_project(client)
    created = create_network(client, network="north south")
    assert created.status_code == 201, created.text

    # Act
    followed = _read_body(get(client, created.headers["Location"]))

    # Assert
    assert created.headers["Location"] == "/api/projects/acme/networks/north%20south"
    assert (followed["project"], followed["framework"]) == ("acme", "pypsa"), followed


def test_a_network_is_listed_and_fetched_by_project_and_name(stack: ExitStack) -> None:
    # Arrange
    client = build_client(stack)
    store_dispatch_network(client)

    # Act
    listed = _read_body(get(client, networks_url()))
    fetched = _read_body(get(client, network_url()))

    # Assert
    assert [(item["name"], item["status"]) for item in listed["items"]] == [("baseline", "not_run")]
    assert (fetched["project"], fetched["framework"]) == ("acme", "pypsa"), fetched
    assert fetched["created_at"] and fetched["version_id"], fetched
    assert (fetched["status"], fetched["metadata"]) == ("not_run", {}), fetched


def test_a_network_s_versions_are_listed_ending_at_the_current_one(stack: ExitStack) -> None:
    # Arrange
    client = build_client(stack)
    store_dispatch_network(client)
    current = _read_body(get(client, network_url()))["version_id"]

    # Act
    listed = _read_body(get(client, f"{network_url()}/versions"))["items"]

    # Assert
    assert listed, "the history is empty"
    assert listed[-1]["version_id"] == current, listed
    authors = [version["authoring_run_id"] for version in listed]
    assert authors == [None] * len(authors), authors


def test_the_components_of_a_named_version_are_listed(stack: ExitStack) -> None:
    # Arrange
    client = build_client(stack)
    store_dispatch_network(client)
    version = _read_body(get(client, network_url()))["version_id"]

    # Act
    listed = _read_body(get(client, f"{components_url('generators')}?version={version}"))

    # Assert
    assert [(item["name"], item["component_type"]) for item in listed["items"]] == [
        ("gas", "Generator")
    ]


def test_a_version_that_does_not_exist_is_refused(stack: ExitStack) -> None:
    # Arrange
    client = build_client(stack)
    store_dispatch_network(client)

    # Act
    response = get(client, f"{network_url()}?version=no-such-version")

    # Assert
    assert response.status_code == 404, response.text


def test_saving_a_new_version_does_not_move_a_network_s_creation_time(stack: ExitStack) -> None:
    # Arrange
    client = build_client(stack)
    create_project(client)
    created_at = _read_body(create_network(client), 201)["created_at"]
    add_dispatch_components(client)

    # Act
    fetched = _read_body(get(client, network_url()))

    # Assert
    assert fetched["created_at"] == created_at, fetched


def test_saving_a_network_does_not_move_it_up_the_listing(stack: ExitStack) -> None:
    # Arrange
    # Checked as "saving does not move a network" rather than by naming an order: git
    # dates a commit to the second, so two networks created in one request pair tie on
    # creation time and no order between them is meaningful.
    client = build_client(stack)
    create_project(client)
    create_network(client, network="baseline")
    create_network(client, network="revision")
    before = _list_network_names(client)
    add_dispatch_components(client)

    # Act
    after = _list_network_names(client)

    # Assert
    assert after == before, after


@pytest.mark.parametrize("backend", ["versioned", "unversioned"])
def test_a_deleted_network_is_gone(
    stack: ExitStack,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
    backend: str,
) -> None:
    # Arrange
    client = build_client_on(stack, monkeypatch, storage_by_backend[backend])
    create_project(client)
    create_network(client)

    # Act
    deleted = delete(client, network_url())

    # Assert
    assert deleted.status_code == 204, deleted.text
    fetched = _read_body(get(client, network_url()), 404)
    assert fetched["type"] == "/problems/network-not-found", fetched
    assert _list_network_names(client) == []


@pytest.mark.parametrize(
    ("project", "network", "slug"),
    [("acme", "ghost", "network-not-found"), ("ghost", "baseline", "project-not-found")],
    ids=["absent-network", "absent-project"],
)
def test_deleting_a_network_that_does_not_exist_is_refused(
    stack: ExitStack, project: str, network: str, slug: str
) -> None:
    # Arrange
    client = build_client(stack)
    create_project(client)

    # Act
    body = _read_body(delete(client, network_url(project, network)), 404)

    # Assert
    assert body["type"] == f"/problems/{slug}", body


def test_a_network_on_a_framework_this_deployment_lacks_is_still_read(
    stack: ExitStack,
    register_stub_framework: Callable[[str], object],
    unregister_framework: Callable[[str], None],
) -> None:
    # Arrange
    register_stub_framework("stub-fw")
    client = build_client(stack)
    create_project(client)
    _read_body(create_network(client, network="legacy", framework="stub-fw"), 201)
    unregister_framework("stub-fw")

    # Act
    body = _read_body(get(client, network_url(network="legacy")))

    # Assert
    assert body["framework"] == "stub-fw", body
