from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from dbos import DBOS, WorkflowStatusString
from fastapi.testclient import TestClient
from httpx import Response

from tests.support.api_client import PROJECT, get, post
from tests.support.network_files import read_upload
from tests.support.waits import wait_until
from tz_ps_conductor.dependencies import get_import_staging_space

EXAMPLE = "example_3.nc"
NETCDF_MEDIA_TYPE = "application/x-netcdf"
PYPSA_NETCDF = "pypsa-netcdf"
CALLIOPE_NETCDF = "calliope-netcdf"
FRAMEWORK_BY_FORMAT = {PYPSA_NETCDF: "PyPSA", CALLIOPE_NETCDF: "Calliope"}
PROBLEM_JSON = "application/problem+json"
_ENDED = ("succeeded", "failed", "cancelled")
ENDED_WORKFLOW_STATUSES = frozenset(
    {
        WorkflowStatusString.SUCCESS.value,
        WorkflowStatusString.ERROR.value,
        WorkflowStatusString.CANCELLED.value,
    }
)


@dataclass
class HeldImports:
    """Stands in for the app's import executor and dispatches nothing until a test hands
    the held ids to the real one."""

    import_ids: list[str] = field(default_factory=list)

    def submit_import(self, import_id: str) -> None:
        self.import_ids.append(import_id)

    def cancel_import(self, import_id: str) -> None:
        return None


@dataclass
class HeldExports:
    """Stands in for the app's export executor and dispatches nothing."""

    export_ids: list[str] = field(default_factory=list)

    def submit_export(self, export_id: str) -> None:
        self.export_ids.append(export_id)

    def cancel_export(self, export_id: str) -> None:
        if export_id in self.export_ids:
            self.export_ids.remove(export_id)


def upload_file(
    client: TestClient,
    network: str,
    file_name: str = EXAMPLE,
    *,
    project: str = PROJECT,
    file_format: str = PYPSA_NETCDF,
    body: bytes | None = None,
) -> Response:
    content = read_upload(file_name) if body is None else body
    response: Response = client.post(
        f"/api/projects/{project}/networks:import",
        params={"name": network, "format": file_format},
        files={"file": (file_name, content, NETCDF_MEDIA_TYPE)},
    )
    return response


def read_problem(response: Response, status: int, slug: str) -> Any:
    assert response.status_code == status, response.text
    body = response.json()
    assert body["type"] == f"/problems/{slug}", body
    return body


def read_import(client: TestClient, import_id: str) -> Any:
    response = get(client, f"/api/imports/{import_id}")
    assert response.status_code == 200, response.text
    return response.json()


def read_export(client: TestClient, export_id: str) -> Any:
    response = get(client, f"/api/exports/{export_id}")
    assert response.status_code == 200, response.text
    return response.json()


def submit_import(client: TestClient, network: str, file_name: str = EXAMPLE) -> str:
    response = upload_file(client, network, file_name)
    assert response.status_code == 202, response.text
    import_id: str = response.json()["id"]
    return import_id


def import_file(client: TestClient, network: str, file_name: str = EXAMPLE) -> None:
    import_id = submit_import(client, network, file_name)
    wait_until(
        lambda: read_import(client, import_id)["status"] == "succeeded", "the import to succeed"
    )


def wait_for_import_end(client: TestClient, import_id: str) -> Any:
    wait_until(lambda: read_import(client, import_id)["status"] in _ENDED, "the import to end")
    return read_import(client, import_id)


def export_network(
    client: TestClient,
    network: str,
    file_format: str = PYPSA_NETCDF,
    *,
    project: str = PROJECT,
    version: str | None = None,
) -> Response:
    params = {"format": file_format}
    if version is not None:
        params["version"] = version
    response: Response = client.post(
        f"/api/projects/{project}/networks/{network}:export", params=params
    )
    return response


def submit_export(client: TestClient, network: str, file_format: str = PYPSA_NETCDF) -> str:
    response = export_network(client, network, file_format)
    assert response.status_code == 202, response.text
    export_id: str = response.json()["id"]
    return export_id


def wait_for_export_end(client: TestClient, export_id: str) -> Any:
    wait_until(lambda: read_export(client, export_id)["status"] in _ENDED, "the export to end")
    return read_export(client, export_id)


def download_export(client: TestClient, export_id: str) -> Response:
    return get(client, f"/api/exports/{export_id}/file")


def cancel_import(client: TestClient, import_id: str) -> Response:
    return post(client, f"/api/imports/{import_id}:cancel")


def cancel_export(client: TestClient, export_id: str) -> Response:
    return post(client, f"/api/exports/{export_id}:cancel")


def read_workflow_status(find_workflow_id: Callable[[], str | None]) -> str | None:
    workflow_id = find_workflow_id()
    if workflow_id is None:
        return None
    status = DBOS.get_workflow_status(workflow_id)
    return None if status is None else str(status.status)


def wait_for_workflow_end(find_workflow_id: Callable[[], str | None]) -> None:
    wait_until(
        lambda: read_workflow_status(find_workflow_id) in ENDED_WORKFLOW_STATUSES,
        "the workflow to end",
    )


def list_staged_files() -> list[Path]:
    directory = get_import_staging_space().directory
    return sorted(directory.iterdir()) if directory.exists() else []


def wait_until_nothing_is_staged() -> None:
    # An import records its outcome before it discards its file, so a poll can see both.
    wait_until(lambda: list_staged_files() == [], "the staged file to be discarded")
