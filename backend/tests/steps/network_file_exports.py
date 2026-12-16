"""The steps here share ``lifecycle_context`` with api_lifecycle.py, and the uploads and
import polls with network_file_uploads.py."""

from __future__ import annotations

import asyncio
import contextlib
import tempfile
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path

import pandas as pd
import pypsa
import pytest
from fastapi.testclient import TestClient
from pytest_bdd import given, parsers, then, when
from starlette.requests import ClientDisconnect
from starlette.types import Message, Scope
from tz_ps_http.routes import get_export_executor_dependency

from tests.steps.api_client import build_client, get
from tests.steps.api_lifecycle import LifecycleContext, _body, _client, _start
from tests.steps.calliope_solve import CalliopeSolveContext
from tests.steps.network_file_uploads import (
    FIXTURES,
    FRAMEWORK_BY_FORMAT,
    PYPSA_NETCDF,
    _upload,
    build_location,
    read_upload,
)
from tests.support.waits import wait_until

_TERMINAL_EXPORT_STATUSES = ("succeeded", "failed", "cancelled")
_CURRENT_VERSION = "current"
_BREAKS_BEFORE_THE_WHOLE_FILE = "before the whole file is sent"
_BREAKS_AT_THE_END = "as the end of the response is sent"
EXPORT_PROBLEM_REMEDY = "Correct the constraint, or take it off the network, then export it again."

_UVICORN_SPEC_VERSION = "2.3"
_RAISING_SPEC_VERSION = "2.4"


@dataclass
class HeldExports:
    """Stands in for the app's export executor and dispatches nothing."""

    export_ids: list[str] = field(default_factory=list)

    def submit_export(self, export_id: str) -> None:
        self.export_ids.append(export_id)

    def cancel_export(self, export_id: str) -> None:
        if export_id in self.export_ids:
            self.export_ids.remove(export_id)


@dataclass
class ExportContext:
    export_id: str = ""
    file_name: str = ""
    downloaded: bytes = b""


@dataclass
class BreakingConnection:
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


def _build_breaking_connection(moment: str) -> BreakingConnection:
    if moment == _BREAKS_BEFORE_THE_WHOLE_FILE:
        return BreakingConnection(_UVICORN_SPEC_VERSION, is_broken_at_the_end=False)
    assert moment == _BREAKS_AT_THE_END, f"no such moment: {moment}"
    return BreakingConnection(_RAISING_SPEC_VERSION, is_broken_at_the_end=True)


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


async def _serve(client: TestClient, path: str, connection: BreakingConnection) -> None:
    scope = _build_get_scope(path, connection.spec_version)
    with contextlib.suppress(ClientDisconnect):
        await client.app(scope, connection.receive, connection.send)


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
    export_context.file_name = _body(lifecycle_context)["file_name"]


@when("the export's file is downloaded")
def _(lifecycle_context: LifecycleContext, export_context: ExportContext) -> None:
    location = f"/api/exports/{export_context.export_id}/file"
    lifecycle_context.response = get(_client(lifecycle_context), location)
    if lifecycle_context.response.status_code == 200:
        export_context.downloaded = lifecycle_context.response.content


@when(parsers.parse("the download of the export's file breaks {moment}"))
def _(lifecycle_context: LifecycleContext, export_context: ExportContext, moment: str) -> None:
    connection = _build_breaking_connection(moment)
    location = f"/api/exports/{export_context.export_id}/file"
    asyncio.run(_serve(_client(lifecycle_context), location, connection))
    assert connection.status == 200, connection.status


@when("the export is fetched")
def _(lifecycle_context: LifecycleContext, export_context: ExportContext) -> None:
    location = f"/api/exports/{export_context.export_id}"
    lifecycle_context.response = get(_client(lifecycle_context), location)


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


@when(
    parsers.parse(
        'the downloaded file is uploaded to project "{project}" as network "{network}" in format '
        '"{file_format}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    export_context: ExportContext,
    project: str,
    network: str,
    file_format: str,
) -> None:
    assert export_context.downloaded, "nothing was downloaded"
    _upload(
        lifecycle_context,
        project,
        network,
        file_format,
        export_context.file_name,
        export_context.downloaded,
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
    assert (body["framework"], body["file_name"]) == (
        FRAMEWORK_BY_FORMAT[file_format],
        f"{network}.nc",
    ), body
    assert body["version_id"] and body["submitted_at"], body


@then("the export reads that its file is there")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["has_file"] is True


@then("the export reads that its file is gone")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["has_file"] is False


@then(parsers.parse('the response is an "{media_type}" attachment named "{file_name}"'))
def _(lifecycle_context: LifecycleContext, media_type: str, file_name: str) -> None:
    _assert_attachment(lifecycle_context, media_type, f'attachment; filename="{file_name}"')


@then(
    parsers.parse(
        'the response is an "{media_type}" attachment whose percent-encoded name is "{file_name}"'
    )
)
def _(lifecycle_context: LifecycleContext, media_type: str, file_name: str) -> None:
    _assert_attachment(lifecycle_context, media_type, f"attachment; filename*=utf-8''{file_name}")


def _assert_attachment(
    lifecycle_context: LifecycleContext, media_type: str, disposition: str
) -> None:
    response = lifecycle_context.response
    assert response is not None
    assert response.headers["content-type"] == media_type, response.headers
    assert response.headers["content-disposition"] == disposition, response.headers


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


@then(parsers.parse('the export failed as "{reason}" with an error naming "{named}"'))
def _(lifecycle_context: LifecycleContext, reason: str, named: str) -> None:
    body = _body(lifecycle_context)
    assert (body["status"], body["failure_reason"]) == ("failed", reason), body
    assert named in body["error"], body


@then(parsers.parse('the export\'s problems are located at "{locations}"'))
def _(lifecycle_context: LifecycleContext, locations: str) -> None:
    problems = _body(lifecycle_context)["problems"]
    assert [build_location(problem) for problem in problems] == locations.split(", "), problems


@then("every problem of the export says what to do next")
def _(lifecycle_context: LifecycleContext) -> None:
    problems = _body(lifecycle_context)["problems"]
    assert problems, problems
    for problem in problems:
        assert problem["message"].endswith(EXPORT_PROBLEM_REMEDY), problem


@then("the downloaded file solves in Calliope to the objective of the Calliope run")
def _(export_context: ExportContext, calliope_solve_context: CalliopeSolveContext) -> None:
    import calliope.model

    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "downloaded.nc"
        path.write_bytes(export_context.downloaded)
        model = calliope.model.read_netcdf(path)
    model.build(backend="highs")
    model.solve()
    objective = float(model.results[model.config.build.objective])
    expected = calliope_solve_context.run["objective"]
    assert objective == pytest.approx(expected, rel=1e-6), (objective, expected)


@then("no export is waiting")
def _(held_exports: HeldExports) -> None:
    assert held_exports.export_ids == []


@then(
    parsers.parse(
        "the downloaded file opens in PyPSA holding the stochastic scenarios, values and "
        'results of "{file_name}"'
    )
)
def _(export_context: ExportContext, file_name: str) -> None:
    with tempfile.TemporaryDirectory() as directory:
        downloaded_path = Path(directory) / "downloaded.nc"
        downloaded_path.write_bytes(export_context.downloaded)
        uploaded_path = Path(directory) / "uploaded.nc"
        uploaded_path.write_bytes(read_upload(file_name))
        downloaded = pypsa.Network(str(downloaded_path))
        uploaded = pypsa.Network(str(uploaded_path))
    assert (
        downloaded.scenario_weightings["weight"].to_dict()
        == uploaded.scenario_weightings["weight"].to_dict()
    )
    assert downloaded.objective == pytest.approx(uploaded.objective)
    for component_type in ("Generator", "Load", "Link", "Bus"):
        held, wanted = downloaded.components[component_type], uploaded.components[component_type]
        numbers = wanted.static.select_dtypes("number").columns
        pd.testing.assert_frame_equal(
            held.static.reindex(wanted.static.index)[numbers],
            wanted.static[numbers],
            check_dtype=False,
            check_names=False,
        )
        for attribute, frame in wanted.dynamic.items():
            if frame.empty:
                assert held.dynamic[attribute].empty, (component_type, attribute)
                continue
            pd.testing.assert_frame_equal(
                held.dynamic[attribute].reindex(columns=frame.columns),
                frame,
                check_dtype=False,
                check_names=False,
                check_freq=False,
            )
