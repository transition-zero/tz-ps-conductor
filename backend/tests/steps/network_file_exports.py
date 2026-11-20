"""The steps here share ``lifecycle_context`` with api_lifecycle.py, and the uploads and
import polls with network_file_uploads.py."""

from __future__ import annotations

import asyncio
import contextlib
import tempfile
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pypsa
import pytest
from fastapi.testclient import TestClient
from pytest_bdd import given, parsers, then, when
from starlette.requests import ClientDisconnect
from starlette.types import Message, Scope
from tz_ps_http.routes import get_export_executor_dependency

from tests.steps.api_lifecycle import LifecycleContext, _body, _client, _start
from tests.steps.network_file_uploads import FRAMEWORK_BY_FORMAT, PYPSA_NETCDF, _upload
from tests.support.api_client import (
    build_client,
    components_url,
    create_network,
    create_project,
    get,
    network_url,
    poll_until_terminal,
    post,
    put,
)
from tests.support.network_files import FIXTURES, read_upload
from tests.support.waits import wait_until

_TERMINAL_EXPORT_STATUSES = ("succeeded", "failed", "cancelled")
_CURRENT_VERSION = "current"
_BREAKS_BEFORE_THE_WHOLE_FILE = "before the whole file is sent"
_BREAKS_AT_THE_END = "as the end of the response is sent"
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


_NOTEBOOK_TIMESTEPS = tuple(f"2005-01-0{day} {hour:02d}:00" for day in (1, 2) for hour in range(24))
_NOTEBOOK_DEMAND = "demand_power@region2"
_CALLIOPE_URL_TOKENS = {
    "Global": "globals",
    "Node": "nodes",
    "Tech": "techs",
    "TechNode": "tech_nodes",
}
# The notebook's two-region model: a gas plant in region1 serving demand in region2 over
# one transmission line, so ac has no TechNode. Calliope builds no model without an input
# that varies over time, so the demand is written as a series after the components.
_NOTEBOOK_COMPONENTS: tuple[dict[str, Any], ...] = (
    {"component_type": "Global", "name": "global", "objective": "min_cost_optimisation"},
    {"component_type": "Node", "name": "region1", "latitude": 40.0, "longitude": -2.0},
    {"component_type": "Node", "name": "region2", "latitude": 40.0, "longitude": 1.0},
    {
        "component_type": "Tech",
        "name": "ccgt",
        "base_tech": "supply",
        "carrier_out[carriers=power]": True,
        "flow_out_eff": 0.5,
        "cost_flow_cap[costs=monetary]": 750.0,
        "cost_flow_out[costs=monetary]": 0.02,
    },
    {
        "component_type": "Tech",
        "name": "demand_power",
        "base_tech": "demand",
        "carrier_in[carriers=power]": True,
    },
    {
        "component_type": "Tech",
        "name": "ac",
        "base_tech": "transmission",
        "carrier_in[carriers=power]": True,
        "carrier_out[carriers=power]": True,
        "link_from": "region1",
        "link_to": "region2",
        "flow_cap_max": 10000.0,
    },
    {
        "component_type": "TechNode",
        "name": "ccgt@region1",
        "tech": "ccgt",
        "node": "region1",
        "flow_cap_max": 30000.0,
    },
    {
        "component_type": "TechNode",
        "name": _NOTEBOOK_DEMAND,
        "tech": "demand_power",
        "node": "region2",
    },
)


@dataclass
class CalliopeSolveContext:
    run: dict[str, Any] = field(default_factory=dict)


@pytest.fixture
def calliope_solve_context() -> CalliopeSolveContext:
    return CalliopeSolveContext()


@given("the notebook network with its demand as a series, as the two-region notebook builds it")
def _(lifecycle_context: LifecycleContext) -> None:
    if lifecycle_context.client is None:
        lifecycle_context.client = build_client(lifecycle_context.stack)
    client = lifecycle_context.client
    assert create_project(client).status_code == 201
    created = create_network(client, framework="calliope", timesteps=_NOTEBOOK_TIMESTEPS)
    assert created.status_code == 201, created.json()
    for body in _NOTEBOOK_COMPONENTS:
        url = components_url(_CALLIOPE_URL_TOKENS[body["component_type"]])
        written = post(client, url, body)
        assert written.status_code == 201, written.json()
    url = f"{network_url()}/series/tech_nodes/sink_use_equals/{_NOTEBOOK_DEMAND}"
    demand = put(client, url, {"values": [1000.0] * len(_NOTEBOOK_TIMESTEPS)})
    assert demand.status_code == 200, demand.json()


@given(parsers.re(r"Global ensure_feasibility (?P<setting>true|false)$"))
def _(lifecycle_context: LifecycleContext, setting: str) -> None:
    operation = {
        "op": "update",
        "type": "globals",
        "name": "global",
        "body": {"ensure_feasibility": setting == "true"},
    }
    patched = post(
        _client(lifecycle_context),
        f"{network_url()}/components:batch",
        {"operations": [operation]},
    )
    assert patched.status_code == 200, patched.json()


@when("a client submits a run for the Calliope network and polls it to completion")
def _(lifecycle_context: LifecycleContext, calliope_solve_context: CalliopeSolveContext) -> None:
    submitted = post(_client(lifecycle_context), f"{network_url()}/runs")
    assert submitted.status_code == 202, submitted.json()
    run_id = submitted.json()["id"]
    calliope_solve_context.run = poll_until_terminal(_client(lifecycle_context), run_id).json()


@then("the Calliope run succeeds")
def _(calliope_solve_context: CalliopeSolveContext) -> None:
    assert calliope_solve_context.run["status"] == "succeeded", calliope_solve_context.run
