"""The dispatch network over "t0" and "t1", with a p_set of 30 then 20 for its load, and the
expansion network, one bus with a 30 MW load and a gas generator whose capacity costs 10 per
MW, solved by the real solver on an unversioned warehouse, and read without a full load."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import ExitStack
from typing import Any

import pytest
from fastapi.testclient import TestClient
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.network_warehouse import (
    PostgresqlNetworkWarehouse,
)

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
from tz_ps_conductor import Project

_GAS_FLOOR = {"name": "gas_floor", "expression": 'sum(Generator[name="gas"].p_nom) >= 40'}


def _create(client: TestClient, template: Any, timesteps: list[str]) -> None:
    assert create_project(client).status_code == 201
    created = create_network(client, timesteps=timesteps)
    assert created.status_code == 201, created.text
    added = add_components(client, build_component_bodies(template))
    assert all(response.status_code == 201 for response in added), [
        response.text for response in added
    ]


def _create_dispatch(client: TestClient) -> None:
    _create(client, SINGLE_SNAPSHOT_DISPATCH, ["t0", "t1"])
    written = put(client, f"{network_url()}/series/loads/p_set/demand", {"values": [30.0, 20.0]})
    assert written.status_code == 200, written.text


def _solve(client: TestClient) -> str:
    response = post(client, f"{network_url()}/runs")
    assert response.status_code == 202, response.text
    run_id: str = response.json()["id"]
    finished = poll_until_terminal(client, run_id)
    assert finished.json()["status"] == "succeeded", finished.json()
    return run_id


def _read(client: TestClient, url: str) -> dict[str, Any]:
    response = get(client, url)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _set_every_full_load_to_raise(monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse(*args: object, **kwargs: object) -> Any:
        raise AssertionError("this read must load no whole network")

    monkeypatch.setattr(Project, "get_network", refuse)
    for warehouse in (GitJsonNetworkWarehouse, JsonNetworkWarehouse, PostgresqlNetworkWarehouse):
        monkeypatch.setattr(warehouse, "get_version", refuse)


@pytest.fixture
def unversioned_client(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield build_client_on(stack, monkeypatch, storage_by_backend["unversioned"])


@pytest.fixture
def versioned_client(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield build_client_on(stack, monkeypatch, storage_by_backend["versioned"])


def test_a_solved_network_names_the_run_that_solved_it_on_an_unversioned_warehouse(
    unversioned_client: TestClient,
) -> None:
    # Arrange
    _create_dispatch(unversioned_client)

    # Act
    run_id = _solve(unversioned_client)

    # Assert
    assert _read(unversioned_client, network_url())["results_run_id"] == run_id


def test_a_network_never_solved_names_no_run_on_an_unversioned_warehouse(
    unversioned_client: TestClient,
) -> None:
    # Arrange
    _create_dispatch(unversioned_client)

    # Act
    network = _read(unversioned_client, network_url())

    # Assert
    assert network["results_run_id"] is None


def test_a_change_of_the_derived_values_keeps_the_run_on_an_unversioned_warehouse(
    unversioned_client: TestClient,
) -> None:
    # Arrange
    _create_dispatch(unversioned_client)
    run_id = _solve(unversioned_client)

    # Act
    changed = put(
        unversioned_client,
        f"{network_url()}/derived-values",
        {"derived_values": [{"name": "out", "expression": "sum(Generator.p)"}]},
    )

    # Assert
    assert changed.status_code == 200, changed.text
    assert _read(unversioned_client, network_url())["results_run_id"] == run_id


@pytest.mark.parametrize("change", ["an input edit", "a slice"])
def test_a_change_of_the_inputs_leaves_the_results_with_no_run_on_an_unversioned_warehouse(
    unversioned_client: TestClient, change: str
) -> None:
    # Arrange
    _create_dispatch(unversioned_client)
    _solve(unversioned_client)

    # Act
    if change == "a slice":
        changed = post(unversioned_client, f"{network_url()}/timesteps:slice", {"keep": ["t1"]})
    else:
        operation = {"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": 150.0}}
        changed = post(
            unversioned_client, f"{network_url()}/components:batch", {"operations": [operation]}
        )

    # Assert
    assert changed.status_code == 200, changed.text
    assert _read(unversioned_client, network_url())["results_run_id"] is None


def test_results_without_series_keep_the_whole_results_on_an_unversioned_warehouse(
    unversioned_client: TestClient,
) -> None:
    # Arrange
    _create(unversioned_client, SINGLE_SNAPSHOT_EXPANSION, ["t0"])
    constrained = put(
        unversioned_client, f"{network_url()}/constraints", {"constraints": [_GAS_FLOOR]}
    )
    assert constrained.status_code == 200, constrained.text
    _solve(unversioned_client)
    whole = _read(unversioned_client, f"{network_url()}/results")

    # Act
    slim = _read(unversioned_client, f"{network_url()}/results?series=false")

    # Assert
    assert whole["constraints"], "the results hold no constraint, so this test proves nothing"
    for key in ("version_id", "authoring_run_id", "objective", "snapshots", "constraints"):
        assert slim[key] == whole[key], key
    gas = {
        attribute: slim["outputs"]["generators"][attribute]["gas"]
        for attribute in ("p_nom_opt", "p")
    }
    assert gas == {"p_nom_opt": pytest.approx(40.0), "p": pytest.approx(30.0)}


def test_results_without_series_are_read_without_a_full_load_of_the_network(
    versioned_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _create(versioned_client, SINGLE_SNAPSHOT_EXPANSION, ["t0"])
    _solve(versioned_client)
    _set_every_full_load_to_raise(monkeypatch)

    # Act
    slim = _read(versioned_client, f"{network_url()}/results?series=false")

    # Assert
    gas = {
        attribute: slim["outputs"]["generators"][attribute]["gas"]
        for attribute in ("p_nom_opt", "p")
    }
    assert gas == {"p_nom_opt": pytest.approx(30.0), "p": pytest.approx(30.0)}
