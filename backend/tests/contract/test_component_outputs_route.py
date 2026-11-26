"""The expansion network, one bus with a 30 MW load and a gas generator whose capacity costs
10 per MW, and the dispatch network over "t0" and "t1" with a p_set of 30 then 20 for its
load, solved by the real solver on an unversioned warehouse."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import ExitStack
from typing import Any

import pytest
from fastapi.testclient import TestClient

from tests.acceptance.dsl.templates import SINGLE_SNAPSHOT_DISPATCH, SINGLE_SNAPSHOT_EXPANSION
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


@pytest.fixture
def unversioned_client(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield build_client_on(stack, monkeypatch, storage_by_backend["unversioned"])


def _create(client: TestClient, template: Any, timesteps: list[str]) -> None:
    assert create_project(client).status_code == 201
    created = create_network(client, timesteps=timesteps)
    assert created.status_code == 201, created.text
    added = add_components(client, build_component_bodies(template))
    assert all(response.status_code == 201 for response in added), [
        response.text for response in added
    ]


def _solve(client: TestClient) -> None:
    run_id: str = post(client, f"{network_url()}/runs").json()["id"]
    finished = poll_until_terminal(client, run_id)
    assert finished.json()["status"] == "succeeded", finished.json()


def _read_outputs(client: TestClient) -> dict[str, Any]:
    response = get(client, f"{network_url()}/components/generators?outputs=true")
    assert response.status_code == 200, response.text
    outputs: dict[str, Any] = response.json()["outputs"]
    return outputs


def test_a_solved_version_answers_each_components_output_constants_on_an_unversioned_warehouse(
    unversioned_client: TestClient,
) -> None:
    # Arrange
    _create(unversioned_client, SINGLE_SNAPSHOT_EXPANSION, ["t0"])
    _solve(unversioned_client)

    # Act
    outputs = _read_outputs(unversioned_client)

    # Assert
    assert outputs["status"] == "succeeded"
    gas = {attribute: outputs["values"]["gas"][attribute] for attribute in ("p_nom_opt", "p")}
    assert gas == {"p_nom_opt": pytest.approx(30.0), "p": pytest.approx(30.0)}
    assert outputs["series"] == {}


def test_a_solved_version_answers_the_length_of_each_longer_series_on_an_unversioned_warehouse(
    unversioned_client: TestClient,
) -> None:
    # Arrange
    _create(unversioned_client, SINGLE_SNAPSHOT_DISPATCH, ["t0", "t1"])
    written = put(
        unversioned_client, f"{network_url()}/series/loads/p_set/demand", {"values": [30.0, 20.0]}
    )
    assert written.status_code == 200, written.text
    _solve(unversioned_client)

    # Act
    outputs = _read_outputs(unversioned_client)

    # Assert
    assert outputs["series"]["gas"]["p"] == 2
    assert "p" not in outputs["values"].get("gas", {})


def test_a_version_with_no_solve_answers_its_status_and_no_outputs_on_an_unversioned_warehouse(
    unversioned_client: TestClient,
) -> None:
    # Arrange
    _create(unversioned_client, SINGLE_SNAPSHOT_EXPANSION, ["t0"])

    # Act
    outputs = _read_outputs(unversioned_client)

    # Assert
    assert (outputs["status"], outputs["values"], outputs["series"]) == ("not_run", {}, {})
