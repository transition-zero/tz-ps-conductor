from __future__ import annotations

import asyncio
import contextlib
import tempfile
from collections.abc import Iterator
from contextlib import ExitStack
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pypsa
import pytest
from fastapi.testclient import TestClient
from httpx import Response
from starlette.requests import ClientDisconnect
from starlette.types import Message, Scope

from tests.support.api_client import (
    PROJECT,
    build_client,
    create_project,
    get,
    network_url,
    set_export_executor,
)
from tests.support.file_transfers import (
    EXAMPLE,
    FRAMEWORK_BY_FORMAT,
    NETCDF_MEDIA_TYPE,
    PYPSA_NETCDF,
    HeldExports,
    download_export,
    export_network,
    import_file,
    read_export,
    read_problem,
    submit_export,
    upload_file,
    wait_for_export_end,
    wait_for_import_end,
)
from tests.support.network_files import FIXTURES

_NETWORK = "iberia"
_UVICORN_SPEC_VERSION = "2.3"
_RAISING_SPEC_VERSION = "2.4"


@dataclass
class _BreakingConnection:
    """The server's side of a download whose connection breaks. An ASGI 2.3 server, as
    uvicorn is, tells the app with an ``http.disconnect`` message; a 2.4 server raises
    ``OSError`` from ``send``."""

    spec_version: str
    is_broken_at_the_end: bool
    status: int = 0
    broken: asyncio.Event = field(default_factory=asyncio.Event)
    has_requested: bool = False

    async def receive(self) -> Message:
        if not self.has_requested:
            self.has_requested = True
            return {"type": "http.request", "body": b"", "more_body": False}
        await self.broken.wait()
        return {"type": "http.disconnect"}

    async def send(self, message: Message) -> None:
        if message["type"] == "http.response.start":
            self.status = message["status"]
        elif self.is_broken_at_the_end and not message.get("more_body", False):
            raise OSError("the connection broke")
        elif not self.is_broken_at_the_end:
            self.broken.set()
            await asyncio.Event().wait()


def _build_get_scope(path: str, spec_version: str) -> Scope:
    return {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": spec_version},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"",
        "root_path": "",
        "headers": [(b"host", b"testserver")],
        "client": ("testclient", 50000),
        "server": ("testserver", 80),
    }


async def _serve(client: TestClient, path: str, connection: _BreakingConnection) -> None:
    scope = _build_get_scope(path, connection.spec_version)
    with contextlib.suppress(ClientDisconnect):
        await client.app(scope, connection.receive, connection.send)


@pytest.fixture
def client() -> Iterator[TestClient]:
    with ExitStack() as stack:
        held = build_client(stack)
        create_project(held)
        yield held


@pytest.fixture
def held_exports() -> HeldExports:
    return HeldExports()


@pytest.fixture
def held_client(held_exports: HeldExports) -> Iterator[TestClient]:
    with ExitStack() as stack:
        held = build_client(stack)
        set_export_executor(stack.enter_context(pytest.MonkeyPatch.context()), held_exports)
        create_project(held)
        yield held


@pytest.fixture
def exported(client: TestClient) -> str:
    """The id of an export of "iberia", imported from example_3.nc, that succeeded."""
    import_file(client, _NETWORK)
    export_id = submit_export(client, _NETWORK)
    assert wait_for_export_end(client, export_id)["status"] == "succeeded"
    return export_id


def _confirm_export(body: Any, status: str, network: str, file_format: str) -> None:
    assert (body["status"], body["project"], body["name"], body["format"]) == (
        status,
        PROJECT,
        network,
        file_format,
    ), body
    assert (body["framework"], body["file_name"]) == (
        FRAMEWORK_BY_FORMAT[file_format],
        f"{network}.nc",
    ), body
    assert body["version_id"] and body["submitted_at"], body


def _confirm_attachment(response: Response, disposition: str) -> None:
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == NETCDF_MEDIA_TYPE, response.headers
    assert response.headers["content-disposition"] == disposition, response.headers


def _confirm_holds_what_the_file_holds(downloaded: bytes, file_name: str) -> None:
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "downloaded.nc"
        path.write_bytes(downloaded)
        opened = pypsa.Network(str(path))
    expected = pypsa.Network(str(FIXTURES / file_name))
    assert sorted(opened.buses.index) == sorted(expected.buses.index)
    assert sorted(opened.generators.index) == sorted(expected.generators.index)
    assert list(opened.snapshots) == list(expected.snapshots)


def test_an_export_runs_to_its_end_and_gives_the_file(client: TestClient) -> None:
    # Arrange
    import_file(client, _NETWORK)

    # Act
    submitted = export_network(client, _NETWORK)
    ended = wait_for_export_end(client, submitted.json()["id"])
    downloaded = download_export(client, ended["id"])

    # Assert
    assert submitted.status_code == 202, submitted.text
    assert submitted.headers["Location"] == f"/api/exports/{submitted.json()['id']}"
    _confirm_export(submitted.json(), "queued", _NETWORK, PYPSA_NETCDF)
    _confirm_export(ended, "succeeded", _NETWORK, PYPSA_NETCDF)
    _confirm_attachment(downloaded, 'attachment; filename="iberia.nc"')
    _confirm_holds_what_the_file_holds(downloaded.content, EXAMPLE)


def test_the_file_of_a_network_whose_name_reads_as_a_url_is_a_netcdf_attachment(
    client: TestClient,
) -> None:
    # Arrange
    import_file(client, "data:,x")
    export_id = submit_export(client, "data:,x")
    wait_for_export_end(client, export_id)

    # Act
    downloaded = download_export(client, export_id)

    # Assert
    _confirm_attachment(downloaded, "attachment; filename*=utf-8''data%3A%2Cx.nc")


def test_the_file_is_gone_after_a_full_download(client: TestClient, exported: str) -> None:
    # Arrange
    assert download_export(client, exported).status_code == 200

    # Act
    response = download_export(client, exported)

    # Assert
    read_problem(response, 410, "export-file-gone")


def test_an_export_says_whether_its_file_is_still_there(client: TestClient, exported: str) -> None:
    # Arrange
    before = read_export(client, exported)

    # Act
    downloaded = download_export(client, exported)
    after = read_export(client, exported)

    # Assert
    assert before["has_file"] is True, before
    assert downloaded.status_code == 200, downloaded.text
    _confirm_export(after, "succeeded", _NETWORK, PYPSA_NETCDF)
    assert after["has_file"] is False, after


@pytest.mark.parametrize(
    ("spec_version", "is_broken_at_the_end"),
    [(_UVICORN_SPEC_VERSION, False), (_RAISING_SPEC_VERSION, True)],
    ids=["before-the-whole-file-is-sent", "as-the-end-of-the-response-is-sent"],
)
def test_the_file_stays_after_a_download_that_breaks(
    client: TestClient, exported: str, spec_version: str, is_broken_at_the_end: bool
) -> None:
    # Arrange
    connection = _BreakingConnection(spec_version, is_broken_at_the_end)
    asyncio.run(_serve(client, f"/api/exports/{exported}/file", connection))
    assert connection.status == 200, connection.status

    # Act
    downloaded = download_export(client, exported)

    # Assert
    assert downloaded.status_code == 200, downloaded.text
    _confirm_holds_what_the_file_holds(downloaded.content, EXAMPLE)


def test_a_pypsa_export_keeps_the_constraints_across_a_new_import(client: TestClient) -> None:
    # Arrange
    # constraints-in-meta.nc holds the constraints "cap" and "share".
    import_file(client, _NETWORK, "constraints-in-meta.nc")
    export_id = submit_export(client, _NETWORK)
    wait_for_export_end(client, export_id)
    downloaded = download_export(client, export_id).content

    # Act
    uploaded = upload_file(client, "seville", "iberia.nc", body=downloaded)
    ended = wait_for_import_end(client, uploaded.json()["id"])

    # Assert
    assert (ended["status"], ended["name"], ended["file_name"]) == (
        "succeeded",
        "seville",
        "iberia.nc",
    ), ended
    held = get(client, network_url(PROJECT, "seville")).json()["constraints"]
    assert [constraint["name"] for constraint in held] == ["cap", "share"], held
    assert (held[0]["expression"], held[0]["description"]) == (
        "sum(Generator.p_nom) <= 200",
        "Fleet capacity",
    ), held


def test_the_file_of_an_export_that_has_not_succeeded_is_refused(
    held_client: TestClient,
) -> None:
    # Arrange
    import_file(held_client, _NETWORK)
    export_id = submit_export(held_client, _NETWORK)

    # Act
    response = download_export(held_client, export_id)

    # Assert
    read_problem(response, 409, "export-not-succeeded")


def test_an_export_nobody_submitted_is_not_found(client: TestClient) -> None:
    # Act
    response = get(client, "/api/exports/no-such-export")

    # Assert
    read_problem(response, 404, "export-not-found")


@pytest.mark.parametrize(
    ("network", "file_format", "version", "status", "slug"),
    [
        (_NETWORK, "nonesuch-netcdf", None, 422, "unknown-file-format"),
        (_NETWORK, "calliope-netcdf", None, 422, "unknown-file-format"),
        ("nowhere", PYPSA_NETCDF, None, 404, "network-not-found"),
        (_NETWORK, PYPSA_NETCDF, "v404", 404, "version-not-found"),
    ],
    ids=["unknown-format", "other-framework", "absent-network", "absent-version"],
)
def test_a_refused_export_queues_nothing(
    held_client: TestClient,
    held_exports: HeldExports,
    network: str,
    file_format: str,
    version: str | None,
    status: int,
    slug: str,
) -> None:
    # Arrange
    import_file(held_client, _NETWORK)

    # Act
    response = export_network(held_client, network, file_format, version=version)

    # Assert
    read_problem(response, status, slug)
    assert held_exports.export_ids == []
