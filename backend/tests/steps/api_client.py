"""Helpers the HTTP steps modules share.

No step definitions here on purpose: every step module is star-imported into one
namespace, so a wording defined twice silently overwrites and breaks the whole suite.
"""

from __future__ import annotations

import json
import time
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import ExitStack
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from tz_ps_http.app import build_app
from tz_ps_http.routes import JSON_MEDIA_TYPE
from tz_ps_models import HandoverKeys, ObjectKey

from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies

__all__ = ["JSON_MEDIA_TYPE"]

PROJECT = "acme"
NETWORK = "baseline"
FRAMEWORK = "pypsa"
OBJECTIVE = 1500.0
SNAPSHOT = "now"
SNAPSHOTS = (SNAPSHOT, "later")
DISPATCH_PER_SNAPSHOT = (30.0, 20.0)

# One bus carrying a 30 MW load and a 100 MW generator priced at 50, so the objective is
# 30 * 50 and the generator is dispatched to 30 MW.
DISPATCH_COMPONENTS: tuple[dict[str, Any], ...] = (
    {"component_type": "Bus", "name": "zone_1"},
    {
        "component_type": "Generator",
        "name": "gas",
        "bus": "zone_1",
        "p_nom": 100.0,
        "marginal_cost": 50.0,
    },
    {"component_type": "Load", "name": "demand", "bus": "zone_1", "p_set": 30.0},
)

EXPANSION_OBJECTIVE = 1800.0
EXPANSION_CAPACITY = 30.0

# The same bus and 30 MW load, with the generator's capacity left to the solver at 10 per
# MW, so it builds 30 MW and the objective is 30 * 50 + 30 * 10.
EXPANSION_COMPONENTS: tuple[dict[str, Any], ...] = (
    {"component_type": "Bus", "name": "zone_1"},
    {
        "component_type": "Generator",
        "name": "gas",
        "bus": "zone_1",
        "p_nom_extendable": True,
        "capital_cost": 10.0,
        "marginal_cost": 50.0,
    },
    {"component_type": "Load", "name": "demand", "bus": "zone_1", "p_set": 30.0},
)

COUPLED_OBJECTIVE = 1000.0
COUPLED_PORT_FLOW = -5.0

# An electrolyser taking power to hydrogen and recovering waste heat: a third port,
# which PyPSA grows per network instance. 10 MW of hydrogen at 0.5 efficiency draws
# 20 MW, so the objective is 20 * 50, and the heat port carries 0.25 * 20.
COUPLED_COMPONENTS: tuple[dict[str, Any], ...] = (
    {"component_type": "Bus", "name": "zone_1"},
    {"component_type": "Bus", "name": "h2"},
    {"component_type": "Bus", "name": "heat"},
    {
        "component_type": "Generator",
        "name": "gas",
        "bus": "zone_1",
        "p_nom": 100.0,
        "marginal_cost": 50.0,
    },
    {"component_type": "Load", "name": "d_h2", "bus": "h2", "p_set": 10.0},
    {"component_type": "Load", "name": "d_heat", "bus": "heat", "p_set": 5.0},
    {
        "component_type": "Link",
        "name": "electrolyser",
        "bus0": "zone_1",
        "bus1": "h2",
        "bus2": "heat",
        "p_nom": 100.0,
        "efficiency": 0.5,
        "efficiency2": 0.25,
    },
)

_TERMINAL = ("succeeded", "failed", "cancelled")


def build_client(
    stack: ExitStack,
    overrides: Mapping[Callable[..., Any], Callable[[], Any]] | None = None,
    allowed_origins: Sequence[str] = (),
) -> TestClient:
    """A client over a fresh app. Server exceptions are returned rather than raised, so a
    scenario can read the problem document the catch-all handler writes."""
    app = build_app(allowed_origins=allowed_origins)
    for dependency, replacement in (overrides or {}).items():
        app.dependency_overrides[dependency] = replacement
    return stack.enter_context(TestClient(app, raise_server_exceptions=False))


def use_storage(monkeypatch: pytest.MonkeyPatch, storage: Mapping[str, object]) -> None:
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": dict(storage)}))
    clear_dependencies()


# Through the config, not a dependency override, so the app's runner shares the routes'
# backend.
def build_client_on(
    stack: ExitStack,
    monkeypatch: pytest.MonkeyPatch,
    storage: Mapping[str, object],
    overrides: Mapping[Callable[..., Any], Callable[[], Any]] | None = None,
) -> TestClient:
    use_storage(monkeypatch, storage)
    return build_client(stack, overrides)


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


def add_dispatch_components(
    client: TestClient, project: str = PROJECT, network: str = NETWORK
) -> list[Response]:
    return add_components(client, DISPATCH_COMPONENTS, project, network)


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
