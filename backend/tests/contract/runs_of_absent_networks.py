from __future__ import annotations

from collections.abc import Iterator
from contextlib import ExitStack
from typing import Any

import pytest
import yaml
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator
from tz_ps_datawarehouse import WarehouseKind
from tz_ps_testing.paths import REPOSITORY

from tests.steps.api_client import (
    build_client,
    delete,
    get,
    network_url,
    poll_until_terminal,
    post,
    store_dispatch_network,
)

_CONTRACT = yaml.safe_load(
    (REPOSITORY / "contracts" / "openapi" / "core-api.yaml").read_text(encoding="utf-8")
)


@pytest.fixture
def client_on_each_kind(warehouse_kind: WarehouseKind) -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield build_client(stack)


def _validate_run(body: Any) -> None:
    rooted = {"$ref": "#/components/schemas/Run", "components": _CONTRACT["components"]}
    Draft202012Validator(rooted).validate(body)


def _solve_the_stored_network(client: TestClient) -> str:
    store_dispatch_network(client)
    run_id: str = post(client, f"{network_url()}/runs", {}).json()["id"]
    assert poll_until_terminal(client, run_id).json()["status"] == "succeeded"
    return run_id


def _find_listed_run(client: TestClient, run_id: str) -> Any:
    page = get(client, "/api/runs").json()
    return next((run for run in page["items"] if run["id"] == run_id), None)


def test_a_run_of_a_stored_network_is_not_absent(client_on_each_kind: TestClient) -> None:
    # Arrange
    client = client_on_each_kind
    run_id = _solve_the_stored_network(client)

    # Act
    listed = _find_listed_run(client, run_id)

    # Assert
    _validate_run(listed)
    assert listed["is_network_absent"] is False
    assert get(client, f"/api/runs/{run_id}").json()["is_network_absent"] is False


def test_a_run_of_a_deleted_network_is_absent_and_still_listed(
    client_on_each_kind: TestClient,
) -> None:
    # Arrange
    client = client_on_each_kind
    run_id = _solve_the_stored_network(client)
    before = get(client, "/api/runs").json()["total"]

    # Act
    assert delete(client, network_url()).status_code == 204

    # Assert
    page = get(client, "/api/runs").json()
    listed = next(run for run in page["items"] if run["id"] == run_id)
    _validate_run(listed)
    assert listed["is_network_absent"] is True
    # The record is kept, so the page still counts it: only a client leaves it out.
    assert page["total"] == before
    assert get(client, f"/api/runs/{run_id}").json()["is_network_absent"] is True
