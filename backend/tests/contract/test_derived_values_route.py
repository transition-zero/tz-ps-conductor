"""The dispatch network over "t0" and "t1", with a p_set of 30 then 20 for its load, on an
unversioned warehouse, which the worker server of the contract tests does not run on."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import ExitStack
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx import Response

from tests.acceptance.dsl.templates import SINGLE_SNAPSHOT_DISPATCH
from tests.support.api_client import (
    add_components,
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

_OUT = {"name": "out", "expression": "sum(Generator.p)"}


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


def _read(client: TestClient, url: str) -> dict[str, Any]:
    response = get(client, url)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _write(
    client: TestClient, derived_values: list[dict[str, str]], headers: dict[str, str] | None = None
) -> Response:
    response: Response = client.put(
        f"{network_url()}/derived-values",
        json={"derived_values": derived_values},
        headers=headers or {},
    )
    return response


def test_derived_values_are_saved_in_one_new_version_on_an_unversioned_warehouse(
    unversioned_client: TestClient,
) -> None:
    # Arrange
    _create_dispatch(unversioned_client)
    before = _read(unversioned_client, network_url())["version_id"]
    sent = [{**_OUT, "unit": "MWh", "description": "Gas over the horizon"}]

    # Act
    response = _write(unversioned_client, sent)

    # Assert
    assert response.status_code == 200, response.text
    version_id = response.json()["version_id"]
    assert version_id != before
    assert response.headers["ETag"] == f'"{version_id}"'
    network = _read(unversioned_client, network_url())
    assert (network["version_id"], network["derived_values"]) == (version_id, sent)


def test_the_derived_values_already_held_write_nothing_on_an_unversioned_warehouse(
    unversioned_client: TestClient,
) -> None:
    # Arrange
    _create_dispatch(unversioned_client)
    held = _write(unversioned_client, [_OUT]).json()["version_id"]

    # Act
    response = _write(unversioned_client, [{**_OUT, "unit": "", "description": ""}])

    # Assert
    assert response.status_code == 200, response.text
    assert response.json()["version_id"] == held
    assert _read(unversioned_client, network_url())["version_id"] == held


def test_a_derived_values_write_with_a_stale_if_match_is_412_on_an_unversioned_warehouse(
    unversioned_client: TestClient,
) -> None:
    # Arrange
    _create_dispatch(unversioned_client)
    read = f'"{_read(unversioned_client, network_url())["version_id"]}"'
    assert _write(unversioned_client, [_OUT], {"If-Match": read}).status_code == 200

    # Act
    response = _write(
        unversioned_client,
        [{"name": "second", "expression": "sum(Generator.p)"}],
        {"If-Match": read},
    )

    # Assert
    assert response.status_code == 412, response.text
    assert response.json()["type"] == "/problems/precondition-failed"
    held = _read(unversioned_client, network_url())["derived_values"]
    assert [value["name"] for value in held] == ["out"]


def test_a_change_of_the_derived_values_keeps_the_results_on_an_unversioned_warehouse(
    unversioned_client: TestClient,
) -> None:
    # Arrange
    _create_dispatch(unversioned_client)
    submitted = post(unversioned_client, f"{network_url()}/runs")
    assert submitted.status_code == 202, submitted.text
    finished = poll_until_terminal(unversioned_client, submitted.json()["id"])
    assert finished.json()["status"] == "succeeded", finished.json()
    solved = _read(unversioned_client, f"{network_url()}/results")

    # Act
    response = _write(unversioned_client, [_OUT])

    # Assert
    assert response.status_code == 200, response.text
    assert _read(unversioned_client, network_url())["status"] == "succeeded"
    results = _read(unversioned_client, f"{network_url()}/results")
    assert results["version_id"] == response.json()["version_id"]
    assert results["objective"] == pytest.approx(solved["objective"])
    assert results["outputs"] == solved["outputs"]
