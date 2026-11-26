from __future__ import annotations

import json
from collections.abc import Iterator
from contextlib import ExitStack

import pytest
from fastapi.testclient import TestClient
from tz_ps_models import ObjectKey

from tests.support.api_client import (
    JSON_MEDIA_TYPE,
    add_components,
    build_client,
    create_network,
    create_project,
    get,
    network_url,
    patch_bytes,
)
from tz_ps_conductor.dependencies import get_object_store
from tz_ps_conductor.series_patch import STAGING_KEY_PREFIX


class _ClientWentAwayError(RuntimeError):
    pass


@pytest.fixture
def client() -> Iterator[TestClient]:
    with ExitStack() as stack:
        client = build_client(stack)
        create_project(client)
        create_network(client, timesteps=["t0", "t1"])
        bodies = (
            {"component_type": "Bus", "name": "zone_1"},
            {"component_type": "Load", "name": "demand", "bus": "zone_1", "p_set": 30.0},
        )
        for response in add_components(client, bodies):
            assert response.status_code == 201, response.text
        yield client


def _change(client: TestClient, component: str) -> int:
    body = json.dumps({"loads": {"p_set": {component: [30.0, 20.0]}}}).encode("utf-8")
    response = patch_bytes(client, f"{network_url()}/series", body, JSON_MEDIA_TYPE)
    return response.status_code


def _read_version_id(client: TestClient) -> str:
    version_id: str = get(client, network_url()).json()["version_id"]
    return version_id


def _assert_no_staged_object() -> None:
    held = list(get_object_store().iterate_keys_under(ObjectKey(STAGING_KEY_PREFIX)))
    assert held == []


@pytest.mark.parametrize(("component", "status"), [("demand", 200), ("ghost", 422)])
def test_a_change_leaves_no_staged_object_whether_it_lands_or_is_refused(
    client: TestClient, component: str, status: int
) -> None:
    # Act
    found = _change(client, component)

    # Assert
    assert found == status
    _assert_no_staged_object()


def test_a_change_the_client_abandons_part_way_leaves_no_staged_object_and_no_version(
    client: TestClient,
) -> None:
    # Arrange
    before = _read_version_id(client)

    def abandon() -> Iterator[bytes]:
        yield b'{"loads": {"p_set": '
        raise _ClientWentAwayError

    # Act
    response = patch_bytes(client, f"{network_url()}/series", abandon(), JSON_MEDIA_TYPE)

    # Assert
    assert response.status_code == 500, response.text
    assert _read_version_id(client) == before
    _assert_no_staged_object()
