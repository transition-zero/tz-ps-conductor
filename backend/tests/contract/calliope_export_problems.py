"""What `GET /exports/{id}` answers for a Calliope export the writer refused. Only a
Calliope network reaches a writer that locates a problem, so this is where the slug and
the shape of a refused export's `problems` are pinned."""

from __future__ import annotations

from contextlib import ExitStack
from typing import Any

import pytest
from starlette.testclient import TestClient
from tz_ps_testing.paths import BACKEND

from tests.steps.api_client import build_client_on, create_project, get
from tests.support.waits import wait_until

CALLIOPE_FIXTURES = BACKEND / "tests" / "fixtures" / "calliope"

NETCDF_MEDIA_TYPE = "application/x-netcdf"
CALLIOPE_NETCDF = "calliope-netcdf"

_PROJECT = "acme"
_NETWORK = "national"
_FILE = "national_scale.nc"
_TERMINAL_STATUSES = ("succeeded", "failed", "cancelled")

# A tech no node holds, so every quantity of the constraint matches nothing.
_GHOST = {"name": "ghost", "expression": 'sum(TechNode[techs="ghost"].flow_cap) <= 5'}


def _import_the_network(client: TestClient) -> str:
    response = client.post(
        f"/api/projects/{_PROJECT}/networks:import",
        params={"name": _NETWORK, "format": CALLIOPE_NETCDF},
        files={"file": (_FILE, (CALLIOPE_FIXTURES / _FILE).read_bytes(), NETCDF_MEDIA_TYPE)},
    )
    assert response.status_code == 202, response.text
    import_id = response.json()["id"]
    wait_until(
        lambda: get(client, f"/api/imports/{import_id}").json()["status"] in _TERMINAL_STATUSES,
        f"import {import_id} ending",
    )
    imported = get(client, f"/api/imports/{import_id}").json()
    assert imported["status"] == "succeeded", imported
    version_id: str = imported["network"]["version_id"]
    return version_id


def _write_the_ghost_constraint(client: TestClient, version_id: str) -> None:
    response = client.put(
        f"/api/projects/{_PROJECT}/networks/{_NETWORK}/constraints",
        json={"constraints": [_GHOST]},
        headers={"If-Match": f'"{version_id}"'},
    )
    assert response.status_code == 200, response.text


def _export_the_network(client: TestClient) -> dict[str, Any]:
    response = client.post(
        f"/api/projects/{_PROJECT}/networks/{_NETWORK}:export", params={"format": CALLIOPE_NETCDF}
    )
    assert response.status_code == 202, response.text
    export_id = response.json()["id"]
    wait_until(
        lambda: get(client, f"/api/exports/{export_id}").json()["status"] in _TERMINAL_STATUSES,
        f"export {export_id} ending",
    )
    exported: dict[str, Any] = get(client, f"/api/exports/{export_id}").json()
    return exported


def test_a_refused_write_answers_its_problems_and_the_unwritable_reason(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> None:
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, default_storage)
        assert create_project(client, _PROJECT).status_code == 201
        _write_the_ghost_constraint(client, _import_the_network(client))

        # Act
        exported = _export_the_network(client)

        # Assert
        assert (exported["status"], exported["failure_reason"]) == (
            "failed",
            "network-file-unwritable",
        )
        [problem] = exported["problems"]
        assert (
            problem["type"],
            problem["component_type"],
            problem["name"],
            problem["attribute"],
        ) == ("constraint-unresolved", "constraints", "ghost", "expression")
        assert problem["message"].endswith(
            "Correct the constraint, or take it off the network, then export it again."
        )
        # The listing in `error` says the same, so a view shows one or the other.
        assert problem["message"] in exported["error"]
