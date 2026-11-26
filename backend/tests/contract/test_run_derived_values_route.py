"""The "two-bus" network of the acceptance templates, over "t0" and "t1": 8 components, so
16 values. The worker server of the contract tests runs on neither an unversioned warehouse
nor a config of its own."""

from __future__ import annotations

import json
from collections.abc import Iterator, Mapping
from contextlib import ExitStack
from typing import Any

import pytest
from fastapi.testclient import TestClient

from tests.acceptance.dsl.templates import TEMPLATES, BuiltTemplate
from tests.support.api_client import (
    add_components,
    build_client,
    build_client_on,
    build_component_bodies,
    build_config,
    create_network,
    create_project,
    get,
    network_url,
    poll_until_terminal,
    post,
    put,
)
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies

_TOTAL = {"name": "total", "expression": "sum(Generator.p)"}


@pytest.fixture
def unversioned_client(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield build_client_on(stack, monkeypatch, storage_by_backend["unversioned"])


def _solve_two_bus(client: TestClient) -> str:
    template = TEMPLATES["two-bus"]
    assert isinstance(template, BuiltTemplate)
    assert create_project(client).status_code == 201
    created = create_network(client, timesteps=["t0", "t1"])
    assert created.status_code == 201, created.text
    added = add_components(client, build_component_bodies(template))
    assert all(response.status_code == 201 for response in added), [
        response.text for response in added
    ]
    submitted = post(client, f"{network_url()}/runs", {"solve_params": {"solver": "highs"}})
    assert submitted.status_code == 202, submitted.text
    run_id: str = submitted.json()["id"]
    finished = poll_until_terminal(client, run_id)
    assert finished.json()["status"] == "succeeded", finished.json()
    return run_id


def _write_total(client: TestClient) -> None:
    written = put(client, f"{network_url()}/derived-values", {"derived_values": [_TOTAL]})
    assert written.status_code == 200, written.text


def test_the_results_derived_values_name_the_current_version_on_an_unversioned_warehouse(
    unversioned_client: TestClient,
) -> None:
    # Arrange
    _solve_two_bus(unversioned_client)
    _write_total(unversioned_client)

    # Act
    response = get(unversioned_client, f"{network_url()}/results/derived-values")

    # Assert
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    assert body["version_id"] == get(unversioned_client, network_url()).json()["version_id"]
    (held,) = body["derived_values"]
    assert held["value"]["rows"][0]["total"] == pytest.approx(80.0)


@pytest.mark.parametrize(
    ("suffix", "body"),
    [("", None), (":calculate", {"derived_values": [_TOTAL]})],
    ids=["the network's own", "drafts"],
)
def test_a_run_whose_version_an_unversioned_warehouse_no_longer_keeps_is_409_results_expired(
    unversioned_client: TestClient, suffix: str, body: Mapping[str, Any] | None
) -> None:
    # Arrange
    run_id = _solve_two_bus(unversioned_client)
    _write_total(unversioned_client)
    url = f"/api/runs/{run_id}/derived-values{suffix}"

    # Act
    response = get(unversioned_client, url) if body is None else post(unversioned_client, url, body)

    # Assert
    assert response.status_code == 409, response.text
    assert response.json()["type"] == "/problems/results-expired"


@pytest.mark.parametrize(
    ("values", "components", "is_live"),
    [(16, 8, True), (15, 8, False), (1_000_000, 7, False)],
    ids=["at both limits", "above the values limit", "above the components limit"],
)
def test_drafts_are_live_while_the_network_holds_at_most_the_limits(
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, object],
    values: int,
    components: int,
    is_live: bool,
) -> None:
    # Arrange
    limits = {"live_evaluation_max_values": values, "live_evaluation_max_components": components}
    monkeypatch.setenv(ENV_VAR, json.dumps(build_config(default_storage, {"http_server": limits})))
    clear_dependencies()
    with ExitStack() as stack:
        client = build_client(stack)
        run_id = _solve_two_bus(client)

        # Act
        response = post(
            client, f"/api/runs/{run_id}/derived-values:calculate", {"derived_values": [_TOTAL]}
        )

    # Assert
    assert response.status_code == 200, response.text
    assert response.json()["is_live"] is is_live
