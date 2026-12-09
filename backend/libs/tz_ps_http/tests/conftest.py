from __future__ import annotations

import time
from collections.abc import Awaitable, Callable, Iterator, Mapping, Sequence
from dataclasses import replace
from pathlib import Path
from typing import Any, TypeVar

import anyio
import pytest
import tz_ps_pypsa
from fastapi.testclient import TestClient
from mcp import Client
from mcp.types import CallToolResult, Tool
from tz_ps_datawarehouse import SolveResult, Warehouse
from tz_ps_http.app import build_app
from tz_ps_http.mcp import McpSettings, build_mcp_server
from tz_ps_http.routes import get_runner_dependency, get_warehouse_dependency
from tz_ps_models import (
    OBJECTIVE,
    OBJECTIVE_CONSTANT,
    NetworkKey,
    ObjectKey,
    RunAttempt,
    SeriesIdentity,
)
from tz_ps_ports import NetworkHandover
from tz_ps_runner import Runner
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

from tz_ps_conductor import Network, Project
from tz_ps_conductor.dependencies import clear_dependencies, get_warehouse
from tz_ps_conductor.seed import SEED_ENV_VAR

T = TypeVar("T")

_ENDED = ("succeeded", "failed", "cancelled")
_HANG_SECONDS = 600


@pytest.fixture(autouse=True)
def no_demo_data_is_seeded(monkeypatch: pytest.MonkeyPatch) -> None:
    """Every client here starts the app, whose start-up writes the demo project into an
    empty storage root."""
    monkeypatch.setenv(SEED_ENV_VAR, "0")


@pytest.fixture
def warehouse() -> Warehouse:
    """The process warehouse, not one of its own: a run authors a version of the network
    it read, so the runner and the test have to be looking at the same one."""
    return get_warehouse()


@pytest.fixture
def make_client(warehouse: Warehouse) -> Callable[[Runner], TestClient]:
    def _make(runner: Runner) -> TestClient:
        # A fresh app per client: overriding the module-level singleton would leak
        # dependencies between tests and need a teardown to undo.
        app = build_app()
        app.dependency_overrides[get_runner_dependency] = lambda: runner
        app.dependency_overrides[get_warehouse_dependency] = lambda: warehouse
        return TestClient(app)

    return _make


@pytest.fixture(autouse=True)
def _release_the_ambient_runner() -> Iterator[None]:
    """DBOS is a process-wide singleton and the ambient runner always launches one, so
    a test that reaches for it would otherwise strand it and break the next suite."""
    yield
    clear_dependencies()


@pytest.fixture
def import_folder(tmp_path: Path) -> Path:
    folder = tmp_path / "mcp-imports"
    folder.mkdir()
    return folder


@pytest.fixture
def export_folder(tmp_path: Path) -> Path:
    folder = tmp_path / "mcp-exports"
    folder.mkdir()
    return folder


@pytest.fixture
def mcp_settings(import_folder: Path, export_folder: Path) -> McpSettings:
    return McpSettings(import_folder=import_folder, export_folder=export_folder)


@pytest.fixture
def call_tool(mcp_settings: McpSettings) -> Callable[..., CallToolResult]:
    def call(
        name: str,
        arguments: dict[str, Any] | None = None,
        *,
        max_response_bytes: int = mcp_settings.max_response_bytes,
    ) -> CallToolResult:
        settings = replace(mcp_settings, max_response_bytes=max_response_bytes)

        async def run() -> CallToolResult:
            async with Client(build_mcp_server(settings)) as client:
                return await client.call_tool(name, arguments or {})

        return anyio.run(run)

    return call


@pytest.fixture
def call_until_ended(call_tool: Callable[..., CallToolResult]) -> Callable[..., CallToolResult]:
    """Calls a tool that waits, again until the work it follows has ended or the call is
    refused. A slow runner then costs time, not a failure; the deadline only catches a
    hang."""

    def call(name: str, arguments: dict[str, Any]) -> CallToolResult:
        deadline = time.monotonic() + _HANG_SECONDS
        while True:
            result = call_tool(name, {**arguments, "wait_seconds": 50})
            content = result.structured_content or {}
            if result.is_error or content["status"] in _ENDED:
                return result
            assert time.monotonic() < deadline, f"{name} did not end in {_HANG_SECONDS} seconds"

    return call


@pytest.fixture
def read_tools(mcp_settings: McpSettings) -> Callable[[], dict[str, Tool]]:
    async def read() -> dict[str, Tool]:
        async with Client(build_mcp_server(mcp_settings)) as client:
            return {tool.name: tool for tool in (await client.list_tools()).tools}

    return lambda: anyio.run(read)


@pytest.fixture
def tools(read_tools: Callable[[], dict[str, Tool]]) -> dict[str, Tool]:
    return read_tools()


@pytest.fixture
def ask_mcp(mcp_settings: McpSettings) -> Callable[[Callable[[Client], Awaitable[T]]], T]:
    def ask(question: Callable[[Client], Awaitable[T]]) -> T:
        async def run() -> T:
            async with Client(build_mcp_server(mcp_settings)) as client:
                return await question(client)

        return anyio.run(run)

    return ask


@pytest.fixture
def save_solved_network() -> Callable[..., str]:
    """Saves a network of one wind generator, then a version that holds results no solve
    ran for, and answers that version's id. ``objective``, ``objective_constant`` and
    ``p_nom_opt`` are what the results hold. ``p`` adds a generator for each name, with
    those values as its output ``p`` over ``timesteps``."""

    def save(
        project: str = "aus",
        network: str = "grid",
        *,
        objective: float = 10.0,
        objective_constant: float = 0.0,
        p_nom_opt: float = 5.0,
        timesteps: tuple[str, ...] = ("t0",),
        p: Mapping[str, Sequence[float]] | None = None,
    ) -> str:
        p = p or {}
        built = Network(name=network, framework=tz_ps_pypsa.FRAMEWORK_NAME)
        built.timesteps = list(timesteps)
        built.add_component("Bus", "north")
        for name in ("wind", *p):
            built.add_component("Generator", name, bus="north", p_nom_extendable=True)
        saved = Project.create(project).save_network(built, title="create network")
        handover = NetworkHandover(
            InMemoryObjectStore(),
            topology=ObjectKey("handover/job-1/0/output/topology.json"),
            series=ObjectKey("handover/job-1/0/output/series.parquet"),
        )
        write_solved_handover(
            handover,
            timesteps=timesteps,
            metadata={OBJECTIVE: objective, OBJECTIVE_CONSTANT: objective_constant},
            series={
                SeriesIdentity("Generator", "wind", "p_nom_opt"): [p_nom_opt],
                **{SeriesIdentity("Generator", name, "p"): held for name, held in p.items()},
            },
        )
        solved = get_warehouse().networks.update(
            NetworkKey(project=project, name=network),
            SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1"), handover),
            "results",
            parent_version_id=saved.version_id,
        )
        return str(solved.version_id)

    return save
