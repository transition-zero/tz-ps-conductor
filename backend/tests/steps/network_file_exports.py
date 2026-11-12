"""The steps here share ``lifecycle_context`` with api_lifecycle.py, and the uploads and
import polls with network_file_uploads.py."""

from __future__ import annotations

import tempfile
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path

import pypsa
import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_http.routes import get_export_executor_dependency

from tests.steps.api_client import build_client, get
from tests.steps.api_lifecycle import LifecycleContext, _body, _client, _start
from tests.steps.network_file_uploads import FIXTURES, PYPSA_NETCDF, _upload, read_upload
from tests.support.waits import wait_until

_TERMINAL_EXPORT_STATUSES = ("succeeded", "failed")
_CURRENT_VERSION = "current"


@dataclass
class HeldExports:
    """Stands in for the app's export executor and dispatches nothing."""

    export_ids: list[str] = field(default_factory=list)

    def submit_export(self, export_id: str) -> None:
        self.export_ids.append(export_id)


@dataclass
class ExportContext:
    export_id: str = ""
    downloaded: bytes = b""


@pytest.fixture
def held_exports() -> Iterator[HeldExports]:
    yield HeldExports()


@pytest.fixture
def export_context() -> ExportContext:
    return ExportContext()


def _export_url(project: str, network: str) -> str:
    return f"/api/projects/{project}/networks/{network}:export"


def _export(
    context: LifecycleContext,
    export: ExportContext,
    project: str,
    network: str,
    params: dict[str, str],
) -> None:
    context.response = _client(context).post(_export_url(project, network), params=params)
    if context.response.status_code == 202:
        export.export_id = _body(context)["id"]


@given("a running API whose exports wait to be run")
def _(lifecycle_context: LifecycleContext, held_exports: HeldExports) -> None:
    overrides = {get_export_executor_dependency: lambda: held_exports}
    _start(lifecycle_context, build_client(lifecycle_context.stack, overrides))


@given(parsers.parse('network "{network}" of "{project}" is imported from "{file_name}"'))
def _(lifecycle_context: LifecycleContext, network: str, project: str, file_name: str) -> None:
    _upload(lifecycle_context, project, network, PYPSA_NETCDF, file_name, read_upload(file_name))
    location = lifecycle_context.response.headers["Location"]  # type: ignore[union-attr]
    client = _client(lifecycle_context)
    wait_until(
        lambda: get(client, location).json()["status"] == "succeeded", "the import to succeed"
    )


@when(parsers.parse('network "{network}" of "{project}" is exported in format "{file_format}"'))
def _(
    lifecycle_context: LifecycleContext,
    export_context: ExportContext,
    network: str,
    project: str,
    file_format: str,
) -> None:
    _export(lifecycle_context, export_context, project, network, {"format": file_format})


@when(
    parsers.parse(
        'network "{network}" of "{project}" is exported in format "{file_format}" at version '
        '"{version}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    export_context: ExportContext,
    network: str,
    project: str,
    file_format: str,
    version: str,
) -> None:
    params = {"format": file_format}
    if version != _CURRENT_VERSION:
        params["version"] = version
    _export(lifecycle_context, export_context, project, network, params)


@when("the export is polled until it ends")
def _(lifecycle_context: LifecycleContext, export_context: ExportContext) -> None:
    client = _client(lifecycle_context)
    location = f"/api/exports/{export_context.export_id}"

    def has_ended() -> bool:
        lifecycle_context.response = get(client, location)
        return bool(_body(lifecycle_context)["status"] in _TERMINAL_EXPORT_STATUSES)

    wait_until(has_ended, "the export to end")


@when("the export's file is downloaded")
def _(lifecycle_context: LifecycleContext, export_context: ExportContext) -> None:
    location = f"/api/exports/{export_context.export_id}/file"
    lifecycle_context.response = get(_client(lifecycle_context), location)
    if lifecycle_context.response.status_code == 200:
        export_context.downloaded = lifecycle_context.response.content


@when(parsers.parse('export "{export_id}" is fetched'))
def _(lifecycle_context: LifecycleContext, export_id: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), f"/api/exports/{export_id}")


@when(
    parsers.parse('the downloaded file is uploaded to project "{project}" as network "{network}"')
)
def _(
    lifecycle_context: LifecycleContext, export_context: ExportContext, project: str, network: str
) -> None:
    assert export_context.downloaded, "nothing was downloaded"
    _upload(
        lifecycle_context, project, network, PYPSA_NETCDF, "iberia.nc", export_context.downloaded
    )


@then("the Location header points at the export")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.response is not None
    location = lifecycle_context.response.headers["Location"]
    assert location == f"/api/exports/{_body(lifecycle_context)['id']}"


@then(
    parsers.parse(
        'the export reads "{status}" for network "{network}" of "{project}" in format '
        '"{file_format}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    status: str,
    network: str,
    project: str,
    file_format: str,
) -> None:
    body = _body(lifecycle_context)
    assert (body["status"], body["project"], body["name"], body["format"]) == (
        status,
        project,
        network,
        file_format,
    ), body
    assert (body["framework"], body["file_name"]) == ("PyPSA", f"{network}.nc"), body
    assert body["version_id"] and body["submitted_at"], body


@then(parsers.parse('the response is an "{media_type}" attachment named "{file_name}"'))
def _(lifecycle_context: LifecycleContext, media_type: str, file_name: str) -> None:
    response = lifecycle_context.response
    assert response is not None
    assert response.headers["content-type"] == media_type, response.headers
    assert response.headers["content-disposition"] == f'attachment; filename="{file_name}"'


@then(parsers.parse('the downloaded file opens in PyPSA holding what "{file_name}" holds'))
def _(export_context: ExportContext, file_name: str) -> None:
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "downloaded.nc"
        path.write_bytes(export_context.downloaded)
        downloaded = pypsa.Network(str(path))
    expected = pypsa.Network(str(FIXTURES / file_name))
    assert sorted(downloaded.buses.index) == sorted(expected.buses.index)
    assert sorted(downloaded.generators.index) == sorted(expected.generators.index)
    assert list(downloaded.snapshots) == list(expected.snapshots)


@then("no export is waiting")
def _(held_exports: HeldExports) -> None:
    assert held_exports.export_ids == []
