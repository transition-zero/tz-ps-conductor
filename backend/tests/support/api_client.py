from __future__ import annotations

import dataclasses
import json
import time
from collections.abc import Iterator, Mapping, Sequence
from contextlib import ExitStack
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from tz_ps_datawarehouse import Warehouse
from tz_ps_http.app import build_app
from tz_ps_http.routes import JSON_MEDIA_TYPE
from tz_ps_models import HandoverKeys, ObjectKey
from tz_ps_ports import ExportExecutor, ImportExecutor
from tz_ps_runner import Runner

from tests.acceptance.dsl.templates import SINGLE_SNAPSHOT_DISPATCH, BuiltTemplate
from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor import dependencies
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies

__all__ = ["JSON_MEDIA_TYPE"]

PROJECT = "acme"
NETWORK = "baseline"
FRAMEWORK = "pypsa"
OBJECTIVE = 1500.0
SNAPSHOT = "now"
SNAPSHOTS = (SNAPSHOT, "later")
DISPATCH_PER_SNAPSHOT = (30.0, 20.0)

_TERMINAL = ("succeeded", "failed", "cancelled")


def build_client(stack: ExitStack, allowed_origins: Sequence[str] = ()) -> TestClient:
    """A client over a fresh app. Server exceptions are returned rather than raised, so a
    scenario can read the problem document the catch-all handler writes."""
    app = build_app(allowed_origins=allowed_origins)
    return stack.enter_context(TestClient(app, raise_server_exceptions=False))


def use_storage(monkeypatch: pytest.MonkeyPatch, storage: Mapping[str, object]) -> None:
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": dict(storage)}))
    clear_dependencies()


def build_client_on(
    stack: ExitStack, monkeypatch: pytest.MonkeyPatch, storage: Mapping[str, object]
) -> TestClient:
    use_storage(monkeypatch, storage)
    return build_client(stack)


# Before the client starts: the app's start-up builds the runner once and keeps it.
def set_runner(monkeypatch: pytest.MonkeyPatch, runner: Runner) -> None:
    monkeypatch.setattr(dependencies, "build_runner", lambda **_: runner)


# The three below go after the client starts, so the runner the app starts keeps the real
# warehouse and executors and only the routes reach the replacement.
def set_warehouse(monkeypatch: pytest.MonkeyPatch, warehouse: object) -> None:
    persistence = dataclasses.replace(
        dependencies.get_persistence(), warehouse=cast(Warehouse, warehouse)
    )
    monkeypatch.setattr(dependencies, "get_persistence", lambda: persistence)


def set_import_executor(monkeypatch: pytest.MonkeyPatch, executor: ImportExecutor) -> None:
    monkeypatch.setattr(dependencies, "DbosImportExecutor", lambda store: executor)


def set_export_executor(monkeypatch: pytest.MonkeyPatch, executor: ExportExecutor) -> None:
    monkeypatch.setattr(dependencies, "DbosExportExecutor", lambda store: executor)


def build_config(
    default_storage: Mapping[str, object], sections: Mapping[str, Mapping[str, object]]
) -> dict[str, object]:
    """``sections`` over the run's default storage, so a test that writes its own config
    keeps the run's warehouse."""
    storage = {**default_storage, **sections.get("storage", {})}
    return {**sections, "storage": storage} if storage else dict(sections)


# TestClient's own return type resolves to Any under strict mypy, so pin it in one place.
def get(client: TestClient, url: str) -> Response:
    response: Response = client.get(url)
    return response


def post(client: TestClient, url: str, body: Mapping[str, Any] | None = None) -> Response:
    response: Response = client.post(url) if body is None else client.post(url, json=body)
    return response


def patch(client: TestClient, url: str, body: Mapping[str, Any]) -> Response:
    response: Response = client.patch(url, json=body)
    return response


def put(client: TestClient, url: str, body: Mapping[str, Any]) -> Response:
    response: Response = client.put(url, json=body)
    return response


def delete(client: TestClient, url: str) -> Response:
    response: Response = client.delete(url)
    return response


def patch_bytes(
    client: TestClient, url: str, body: bytes | Iterator[bytes], media_type: str
) -> Response:
    """``body`` may be an iterator, so a scenario can stop sending it part way."""
    response: Response = client.patch(url, content=body, headers={"Content-Type": media_type})
    return response


def networks_url(project: str = PROJECT) -> str:
    return f"/api/projects/{project}/networks"


def network_url(project: str = PROJECT, network: str = NETWORK) -> str:
    return f"{networks_url(project)}/{network}"


def components_url(segment: str, project: str = PROJECT, network: str = NETWORK) -> str:
    return f"{network_url(project, network)}/components/{segment}"


def create_project(client: TestClient, name: str = PROJECT) -> Response:
    return post(client, "/api/projects", {"name": name})


def create_network(
    client: TestClient,
    project: str = PROJECT,
    network: str = NETWORK,
    framework: str = FRAMEWORK,
    timesteps: Sequence[str] = (),
) -> Response:
    body = {"name": network, "framework": framework, "timesteps": list(timesteps)}
    return post(client, networks_url(project), body)


# The URL segment and the body's component_type are different spellings of one type and
# cannot be derived from each other, so a fixture states both rather than reusing one.
URL_TOKENS = {
    "Bus": "buses",
    "Carrier": "carriers",
    "Generator": "generators",
    "GlobalConstraint": "global_constraints",
    "Line": "lines",
    "Link": "links",
    "Load": "loads",
    "StorageUnit": "storage_units",
    "Store": "stores",
}


def add_components(
    client: TestClient,
    bodies: tuple[dict[str, Any], ...],
    project: str = PROJECT,
    network: str = NETWORK,
) -> list[Response]:
    return [
        post(client, components_url(URL_TOKENS[body["component_type"]], project, network), body)
        for body in bodies
    ]


def build_component_bodies(template: BuiltTemplate) -> tuple[dict[str, Any], ...]:
    return tuple(
        {"component_type": component.component_type, "name": component.name, **component.attributes}
        for component in template.components
    )


def add_dispatch_components(
    client: TestClient, project: str = PROJECT, network: str = NETWORK
) -> list[Response]:
    return add_components(
        client, build_component_bodies(SINGLE_SNAPSHOT_DISPATCH), project, network
    )


def build_handover_keys(prefix: str) -> HandoverKeys:
    return HandoverKeys(
        topology=ObjectKey(f"{prefix}/topology.json"), series=ObjectKey(f"{prefix}/series.parquet")
    )


def store_dispatch_network(client: TestClient) -> None:
    create_project(client)
    create_network(client)
    add_dispatch_components(client)


def poll_until_terminal(client: TestClient, run_id: str) -> Response:
    deadline = time.monotonic() + TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        response = get(client, f"/api/runs/{run_id}")
        if response.json()["status"] in _TERMINAL:
            return response
        time.sleep(0.01)
    raise AssertionError(f"run {run_id!r} never reached a terminal state")
