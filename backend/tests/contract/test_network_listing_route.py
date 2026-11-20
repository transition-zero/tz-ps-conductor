from __future__ import annotations

import time
from collections.abc import Iterator
from contextlib import ExitStack

import pytest
from fastapi.testclient import TestClient

from tests.support.api_client import (
    build_client,
    build_client_on,
    create_network,
    create_project,
    get,
)

_JSON = "application/json"
_PROBLEM_JSON = "application/problem+json"


@pytest.fixture
def stack() -> Iterator[ExitStack]:
    with ExitStack() as held:
        yield held


@pytest.fixture(params=["versioned", "unversioned"])
def backend_client(
    request: pytest.FixtureRequest,
    stack: ExitStack,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
) -> TestClient:
    return build_client_on(stack, monkeypatch, storage_by_backend[request.param])


def _create_networks(client: TestClient, *networks: tuple[str, str]) -> None:
    for project, network in networks:
        if get(client, f"/api/projects/{project}").status_code == 404:
            create_project(client, project)
        assert create_network(client, project, network).status_code == 201


def _list_networks(client: TestClient, query: str = "") -> tuple[list[tuple[str, str]], int]:
    response = get(client, f"/api/networks?{query}")
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith(_JSON), response.headers
    body = response.json()
    return [(item["project"], item["name"]) for item in body["items"]], body["total"]


def _wait_for_the_next_second() -> None:
    time.sleep(1.0 - time.time() % 1.0 + 0.01)


def test_a_search_matches_part_of_a_network_s_name_in_any_case(
    backend_client: TestClient,
) -> None:
    # Arrange
    _create_networks(
        backend_client,
        ("acme", "Offshore wind"),
        ("zeta", "wind 2030"),
        ("wind-farms", "Baseline"),
    )

    # Act
    listed = _list_networks(backend_client, "search=WIND")

    # Assert
    assert listed == ([("acme", "Offshore wind"), ("zeta", "wind 2030")], 2), listed


def test_a_trimmed_search_pages_through_the_matches(backend_client: TestClient) -> None:
    # Arrange
    _create_networks(backend_client, *(("acme", name) for name in ("a1", "a2", "b3", "a4", "a5")))

    # Act
    listed = _list_networks(backend_client, "search=%20a%20&limit=2&offset=2")

    # Assert
    assert listed == ([("acme", "a4"), ("acme", "a5")], 4), listed


def test_with_no_sort_networks_list_by_name_before_project(backend_client: TestClient) -> None:
    # Arrange
    _create_networks(backend_client, ("zeta", "Alpha"), ("acme", "Beta"))

    # Act
    unsorted, _ = _list_networks(backend_client)
    by_project, _ = _list_networks(backend_client, "sort=project")

    # Assert
    assert unsorted == [("zeta", "Alpha"), ("acme", "Beta")], unsorted
    assert by_project == [("acme", "Beta"), ("zeta", "Alpha")], by_project


@pytest.mark.parametrize(
    ("sort", "expected"),
    [
        ("name", [("acme", "alpha"), ("zeta", "Alpha"), ("acme", "beta"), ("acme", "Gamma")]),
        ("-name", [("acme", "Gamma"), ("acme", "beta"), ("acme", "alpha"), ("zeta", "Alpha")]),
        ("project", [("acme", "Gamma"), ("acme", "alpha"), ("acme", "beta"), ("zeta", "Alpha")]),
        ("-project", [("zeta", "Alpha"), ("acme", "Gamma"), ("acme", "alpha"), ("acme", "beta")]),
    ],
)
def test_networks_sort_by_name_or_project_ties_by_project_then_name(
    backend_client: TestClient, sort: str, expected: list[tuple[str, str]]
) -> None:
    # Arrange
    _create_networks(
        backend_client, ("zeta", "Alpha"), ("acme", "beta"), ("acme", "Gamma"), ("acme", "alpha")
    )

    # Act
    listed, _ = _list_networks(backend_client, f"sort={sort}")

    # Assert
    assert listed == expected, listed


def test_networks_sort_by_when_they_were_updated_either_way(backend_client: TestClient) -> None:
    # Arrange
    _create_networks(backend_client, ("zeta", "b-first"))
    _wait_for_the_next_second()
    _create_networks(backend_client, ("acme", "a-second"))

    # Act
    newest_first, _ = _list_networks(backend_client, "sort=-updated_at")
    oldest_first, _ = _list_networks(backend_client, "sort=updated_at")

    # Assert
    assert newest_first == [("acme", "a-second"), ("zeta", "b-first")], newest_first
    assert oldest_first == [("zeta", "b-first"), ("acme", "a-second")], oldest_first


@pytest.mark.parametrize("query", ["sort=buses", "search=a%00b"], ids=["unknown-sort", "nul"])
def test_an_unknown_sort_or_a_search_holding_the_nul_character_is_refused(
    stack: ExitStack, query: str
) -> None:
    # Arrange
    client = build_client(stack)

    # Act
    response = get(client, f"/api/networks?{query}")

    # Assert
    assert response.status_code == 422, response.text
    assert response.headers["content-type"].startswith(_PROBLEM_JSON), response.headers
    assert response.json()["type"] == "/problems/validation-failed", response.json()
