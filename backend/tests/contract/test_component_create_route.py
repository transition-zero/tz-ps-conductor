from __future__ import annotations

import json
from collections.abc import Iterator
from contextlib import ExitStack
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx import Response

from tests.support.api_client import (
    build_client,
    components_url,
    create_network,
    create_project,
    get,
    post,
    store_dispatch_network,
)

_BUSES = components_url("buses")
_GENERATORS = components_url("generators")
_PROBLEM_JSON = "application/problem+json"
_MAINTENANCE = {
    "maintainable": True,
    "maintenance_duration": 48.0,
    "maintenance_events": 2,
    "maintenance_pu": 0.25,
}


@pytest.fixture
def client() -> Iterator[TestClient]:
    with ExitStack() as stack:
        held = build_client(stack)
        create_project(held)
        create_network(held)
        yield held


def _read_body(response: Response, status: int) -> Any:
    assert response.status_code == status, response.text
    return response.json()


def _post_bus(client: TestClient, content: bytes, media_type: str) -> Response:
    response: Response = client.post(_BUSES, content=content, headers={"Content-Type": media_type})
    return response


def _add_bus(client: TestClient, name: str) -> None:
    _read_body(post(client, _BUSES, {"component_type": "Bus", "name": name}), 201)


def _list_generators(client: TestClient) -> list[Any]:
    items: list[Any] = _read_body(get(client, _GENERATORS), 200)["items"]
    return items


def _as_numbers(curve: dict[str, float]) -> dict[float, float]:
    """A JSON object has string keys, so "0" and "0.0" are the same breakpoint."""
    return {float(x): y for x, y in curve.items()}


def test_a_component_is_listed_under_the_plural_type_it_was_created_with() -> None:
    with ExitStack() as stack:
        # Arrange
        client = build_client(stack)
        store_dispatch_network(client)

        # Act
        listed = _list_generators(client)

    # Assert
    assert [(item["name"], item["component_type"]) for item in listed] == [("gas", "Generator")]


def test_a_body_naming_its_type_in_the_singular_is_accepted(client: TestClient) -> None:
    # Act
    response = post(client, _BUSES, {"component_type": "Bus", "name": "zone_9"})

    # Assert
    assert _read_body(response, 201)["component"]["component_type"] == "Bus"


def test_creating_a_component_answers_the_component_it_created(client: TestClient) -> None:
    # Arrange
    _add_bus(client, "zone_1")
    body = {"component_type": "Generator", "name": "gas", "bus": "zone_1", "p_nom": 100}

    # Act
    created = _read_body(post(client, _GENERATORS, body), 201)["component"]

    # Assert
    assert (created["name"], created["component_type"]) == ("gas", "Generator")
    assert (created["bus"], created["p_nom"]) == ("zone_1", 100)


def test_creating_a_component_with_a_curve_in_its_body_stores_the_curve(
    client: TestClient,
) -> None:
    # Arrange
    _add_bus(client, "zone_1")
    body = {
        "component_type": "Generator",
        "name": "gas",
        "bus": "zone_1",
        "p_nom": 100,
        "capital_cost": {"0": 0.0, "100": 4000.0},
    }

    # Act
    created = _read_body(post(client, _GENERATORS, body), 201)["component"]

    # Assert
    assert created["capital_cost"] == {"0.0": 0.0, "100.0": 4000.0}
    listed = [_as_numbers(item["capital_cost"]) for item in _list_generators(client)]
    assert listed == [{0.0: 0.0, 100.0: 4000.0}]


@pytest.mark.parametrize("media_type", ["text/plain", "application/vnd.x+json"])
def test_a_create_in_a_media_type_other_than_json_is_refused(
    client: TestClient, media_type: str
) -> None:
    # Act
    response = _post_bus(
        client, json.dumps({"component_type": "Bus", "name": "zone_9"}).encode(), media_type
    )

    # Assert
    assert _read_body(response, 415)["type"] == "/problems/unsupported-media-type"
    assert response.headers["content-type"].startswith(_PROBLEM_JSON)


def test_a_malformed_body_in_an_unsupported_media_type_is_refused_for_the_media_type(
    client: TestClient,
) -> None:
    # Act
    response = _post_bus(client, b"{", "application/vnd.x+json")

    # Assert
    assert _read_body(response, 415)["type"] == "/problems/unsupported-media-type"
    assert response.headers["content-type"].startswith(_PROBLEM_JSON)


def test_a_create_whose_media_type_carries_a_charset_is_accepted(client: TestClient) -> None:
    # Act
    response = _post_bus(
        client,
        json.dumps({"component_type": "Bus", "name": "zone_9"}).encode(),
        "application/json; charset=utf-8",
    )

    # Assert
    assert response.status_code == 201, response.text
    assert response.headers["content-type"].startswith("application/json")


def test_a_body_naming_a_different_type_is_refused_naming_the_type_the_path_meant(
    client: TestClient,
) -> None:
    # Act
    response = post(client, _BUSES, {"component_type": "Generator", "name": "zone_9"})

    # Assert
    body = _read_body(response, 422)
    assert body["type"] == "/problems/component-type-mismatch", body
    assert "'Bus'" in body["detail"], body


def test_a_piecewise_curve_is_written_and_read_back(client: TestClient) -> None:
    # Arrange
    curve = {"0": 0.0, "500": 400000.0}
    _add_bus(client, "b")
    body = {"component_type": "Generator", "name": "g", "bus": "b", "capital_cost": curve}

    # Act
    created = _read_body(post(client, _GENERATORS, body), 201)["component"]

    # Assert
    assert _as_numbers(created["capital_cost"]) == _as_numbers(curve)
    listed = [_as_numbers(item["capital_cost"]) for item in _list_generators(client)]
    assert listed == [_as_numbers(curve)]


def test_the_maintenance_attributes_are_written_and_read_back(client: TestClient) -> None:
    # Arrange
    _add_bus(client, "b")
    body = {"component_type": "Generator", "name": "g", "bus": "b", **_MAINTENANCE}

    # Act
    created = _read_body(post(client, _GENERATORS, body), 201)["component"]

    # Assert
    assert {key: created[key] for key in _MAINTENANCE} == _MAINTENANCE
    listed = _list_generators(client)
    assert [{key: item[key] for key in _MAINTENANCE} for item in listed] == [_MAINTENANCE]
