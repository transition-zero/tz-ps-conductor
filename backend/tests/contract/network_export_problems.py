"""What `GET /exports/{id}` answers for a failed export: its problems and its error."""

from __future__ import annotations

from contextlib import ExitStack
from typing import Any

import pytest
import yaml
from starlette.testclient import TestClient
from tz_ps_http.app import build_app
from tz_ps_models import FailureReason
from tz_ps_models.network_export import build_unresolved_constraint_problem
from tz_ps_ports import SolveError
from tz_ps_testing.paths import REPOSITORY

from tests.steps.api_client import build_client_on, create_project, get
from tests.steps.network_file_uploads import NETCDF_MEDIA_TYPE, PYPSA_NETCDF, read_upload
from tests.support.waits import wait_until

CONTRACT = REPOSITORY / "contracts" / "openapi" / "core-api.yaml"

_PROJECT = "acme"
_NETWORK = "iberia"
_TERMINAL_STATUSES = ("succeeded", "failed", "cancelled")

_UNWRITABLE_FORMAT = "nonesuch-netcdf"


def _import_file(client: TestClient, file_name: str) -> None:
    response = client.post(
        f"/api/projects/{_PROJECT}/networks:import",
        params={"name": _NETWORK, "format": PYPSA_NETCDF},
        files={"file": (file_name, read_upload(file_name), NETCDF_MEDIA_TYPE)},
    )
    assert response.status_code == 202, response.text
    import_id = response.json()["id"]
    wait_until(
        lambda: get(client, f"/api/imports/{import_id}").json()["status"] in _TERMINAL_STATUSES,
        f"import {import_id} ending",
    )


def _export_network(client: TestClient) -> dict[str, Any]:
    response = client.post(
        f"/api/projects/{_PROJECT}/networks/{_NETWORK}:export", params={"format": PYPSA_NETCDF}
    )
    assert response.status_code == 202, response.text
    export_id = response.json()["id"]
    wait_until(
        lambda: _read_export(client, export_id)["status"] in _TERMINAL_STATUSES,
        f"export {export_id} ending",
    )
    return _read_export(client, export_id)


def _read_export(client: TestClient, export_id: str) -> dict[str, Any]:
    exported: dict[str, Any] = get(client, f"/api/exports/{export_id}").json()
    return exported


def _run_export(
    stack: ExitStack, monkeypatch: pytest.MonkeyPatch, storage: dict[str, object]
) -> dict[str, Any]:
    client = build_client_on(stack, monkeypatch, storage)
    assert create_project(client, _PROJECT).status_code == 201
    _import_file(client, "valid-values.nc")
    return _export_network(client)


def test_the_export_schema_carries_the_shared_item_schema() -> None:
    # Arrange
    published = yaml.safe_load(CONTRACT.read_text())["components"]["schemas"]
    served = build_app().openapi()["components"]["schemas"]

    # Act
    problems = served["NetworkExport"]["properties"]["problems"]

    # Assert
    assert "problems" in served["NetworkExport"]["required"]
    assert "problems" in published["NetworkExport"]["required"]
    assert problems["items"]["$ref"].endswith("/LocatedMessage")
    assert published["NetworkExport"]["properties"]["problems"]["items"]["$ref"].endswith(
        "/LocatedMessage"
    )


def test_a_succeeded_export_answers_an_empty_list_of_problems(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> None:
    # Arrange
    with ExitStack() as stack:
        # Act
        exported = _run_export(stack, monkeypatch, default_storage)

        # Assert
        assert (exported["status"], exported["problems"]) == ("succeeded", [])


def test_a_refused_write_answers_its_problems_and_the_unwritable_reason(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> None:
    # Arrange
    problem = build_unresolved_constraint_problem("ghost", "the constraint does not resolve")

    def refuse_the_write(*_: object, **__: object) -> None:
        raise SolveError(FailureReason.INVALID, "refused", problems=(problem,))

    monkeypatch.setattr(
        "tz_ps_runner.LocalProcessExporter.write_file", staticmethod(refuse_the_write)
    )
    with ExitStack() as stack:
        # Act
        exported = _run_export(stack, monkeypatch, default_storage)

        # Assert
        assert exported["failure_reason"] == "network-file-unwritable"
        assert exported["problems"] == [
            {
                "type": "constraint-unresolved",
                "component_type": "constraints",
                "name": "ghost",
                "attribute": "expression",
                "message": problem.message,
            }
        ]
