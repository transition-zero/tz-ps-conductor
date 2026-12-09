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
    OBJECTIVE,
    build_client,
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


def test_a_run_that_succeeded_lists_its_objective_and_its_solve_time(
    client_on_each_kind: TestClient,
) -> None:
    # Arrange
    client = client_on_each_kind
    store_dispatch_network(client)
    run_id: str = post(client, f"{network_url()}/runs", {}).json()["id"]

    # Act
    run = poll_until_terminal(client, run_id).json()

    # Assert
    assert run["status"] == "succeeded", run
    _validate_run(run)
    assert [(fact["name"], fact["label"], fact["unit"]) for fact in run["facts"]] == [
        ("objective", "Objective", None),
        ("solve_seconds", "Solve time", "s"),
    ]
    objective, solve_seconds = (fact["value"] for fact in run["facts"])
    assert objective == pytest.approx(OBJECTIVE)
    assert solve_seconds == run["solve_seconds"]
    assert solve_seconds is not None and solve_seconds >= 0
    assert all(fact["description"] for fact in run["facts"])
    assert get(client, f"/api/runs/{run_id}").json()["facts"] == run["facts"]


def test_a_run_that_has_not_succeeded_lists_no_fact(client_on_each_kind: TestClient) -> None:
    # Arrange
    client = client_on_each_kind
    store_dispatch_network(client)

    # Act
    submitted = post(client, f"{network_url()}/runs", {})

    # Assert
    assert submitted.json()["status"] == "queued", submitted.text
    _validate_run(submitted.json())
    assert submitted.json()["facts"] == []
