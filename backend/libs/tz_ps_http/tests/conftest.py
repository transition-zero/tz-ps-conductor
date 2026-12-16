from __future__ import annotations

import time
from collections.abc import Awaitable, Callable, Iterator, Mapping, Sequence
from dataclasses import replace
from datetime import UTC, datetime, timedelta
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
    VersionInfo,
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
def list_as_created_again(monkeypatch: pytest.MonkeyPatch) -> Callable[[str], None]:
    """Lists the versions of the network named as a PostgreSQL warehouse lists a network
    deleted and created again under its name: the same version ids, saved later by no run
    and no import."""
    listed = Project.list_versions

    def take(network: str) -> None:
        def list_again(self: Project, name: str, **filters: Any) -> list[VersionInfo]:
            held = listed(self, name, **filters)
            if name != network:
                return held
            later = datetime.now(UTC) + timedelta(days=1)
            return [
                info.model_copy(
                    update={
                        "title": "Another network",
                        "created_at": later,
                        "authoring_run_id": None,
                        "authoring_import_id": None,
                    }
                )
                for info in held
            ]

        monkeypatch.setattr(Project, "list_versions", list_again)

    return take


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


@pytest.fixture
def solve_network(
    call_tool: Callable[..., CallToolResult], call_until_ended: Callable[..., CallToolResult]
) -> Callable[..., str]:
    """Saves ``built`` into a new project ``aus``, solves it with ``arguments`` beside the
    version, and answers the version the solve wrote."""

    def solve(built: Network, **arguments: Any) -> str:
        saved = Project.create("aus").save_network(built, title="create network")
        started = call_tool(
            "solve_network",
            {
                "project": "aus",
                "network": built.name,
                "version_id": str(saved.version_id),
                **arguments,
            },
        )
        assert not started.is_error, started.content
        ended = call_until_ended("get_run", {"run_id": started.structured_content["run_id"]})
        content = ended.structured_content
        assert content["status"] == "succeeded", content
        return str(content["output_version_id"])

    return solve


@pytest.fixture
def letter_case_network() -> Network:
    """Three buses with no line between them, two named ``bus A`` and ``bus a``, each with
    a load and a generator of its own price. ``build B`` is extendable and holds 20 MW at a
    capital cost of 10, so the solve holds 200 apart as the objective constant. ``co2_cap``
    binds nothing."""
    built = Network(name="grid", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.timesteps = ["t0", "t1", "t2"]
    built.add_component("Carrier", "gas", co2_emissions=0.2)
    for bus, price in (("bus A", 10.0), ("bus B", 30.0), ("bus a", 50.0)):
        built.add_component("Bus", bus)
        built.add_component("Load", f"load at {bus}", bus=bus, p_set=[10.0, 20.0, 30.0])
        built.add_component(
            "Generator", f"gas at {bus}", bus=bus, carrier="gas", p_nom=100.0, marginal_cost=price
        )
    built.add_component(
        "Generator",
        "build B",
        bus="bus B",
        p_nom=20.0,
        p_nom_extendable=True,
        capital_cost=10.0,
        marginal_cost=40.0,
    )
    built.add_component(
        "GlobalConstraint",
        "co2_cap",
        type="primary_energy",
        carrier_attribute="co2_emissions",
        sense="<=",
        constant=1000.0,
    )
    return built
