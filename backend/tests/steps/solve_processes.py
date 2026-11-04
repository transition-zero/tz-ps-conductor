from __future__ import annotations

import json
import subprocess
import sys
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_ports import NetworkHandover, SolveRequest
from tz_ps_runner import LocalProcessSolver, SolveProcessSettings
from tz_ps_testing import solve_process_parent
from tz_ps_testing import solve_process_stand_ins as stand_ins

from tests.conftest import StubFramework
from tests.steps.api_client import build_client, build_config, get, poll_until_terminal
from tests.steps.api_lifecycle import LifecycleContext, _body, _client, _start
from tests.steps.solve_preflight import (
    STUB_FRAMEWORK,
    StubRunContext,
    build_stub_network,
    register,
    save_and_count,
    start_composer_with,
)
from tz_ps_composer.dependencies import ENV_VAR, clear_dependencies

# Below every limit these scenarios set, so the start-up check passes.
_QUERY_LIMIT_BYTES = 67_108_864
_TIMEOUT_SECONDS = 60.0
_QUIET_SECONDS = 1.0


@dataclass
class SolveProcessContext:
    start_error: Exception | None = None


@pytest.fixture
def solve_process_context() -> SolveProcessContext:
    return SolveProcessContext()


UseComputeConfig = Callable[[int, int], None]


@pytest.fixture
def use_compute_config(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, str]
) -> UseComputeConfig:
    def use(solve_limit_bytes: int, query_limit_bytes: int) -> None:
        compute = {
            "memory_limit_bytes": query_limit_bytes,
            "solve_memory_limit_bytes": solve_limit_bytes,
        }
        config = build_config(default_storage, {"compute": compute})
        monkeypatch.setenv(ENV_VAR, json.dumps(config))
        clear_dependencies()

    return use


@given(parsers.parse("a running API whose solves may use {limit:d} bytes"))
def _(
    lifecycle_context: LifecycleContext, use_compute_config: UseComputeConfig, limit: int
) -> None:
    use_compute_config(limit, _QUERY_LIMIT_BYTES)
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@given(
    parsers.parse(
        "a running API whose solves may use {solve_limit:d} bytes and whose queries may use "
        "{query_limit:d} bytes"
    )
)
def _(
    lifecycle_context: LifecycleContext,
    use_compute_config: UseComputeConfig,
    solve_limit: int,
    query_limit: int,
) -> None:
    use_compute_config(solve_limit, query_limit)
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@given(
    parsers.parse(
        "a deployment whose solves may use {solve_limit:d} bytes and whose queries may use "
        "{query_limit:d} bytes"
    )
)
def _(use_compute_config: UseComputeConfig, solve_limit: int, query_limit: int) -> None:
    use_compute_config(solve_limit, query_limit)


@when("the API is started")
def _(lifecycle_context: LifecycleContext, solve_process_context: SolveProcessContext) -> None:
    try:
        build_client(lifecycle_context.stack)
    except Exception as error:
        solve_process_context.start_error = error


@then(parsers.parse('the API does not start, and the error names "{setting}"'))
def _(solve_process_context: SolveProcessContext, setting: str) -> None:
    assert solve_process_context.start_error is not None, "the API started"
    assert setting in str(solve_process_context.start_error)


@then("the API answers the next request")
def _(lifecycle_context: LifecycleContext) -> None:
    response = get(_client(lifecycle_context), "/api/projects")
    assert response.status_code == 200, response.text


@then("every run submitted succeeds")
def _(lifecycle_context: LifecycleContext) -> None:
    client = _client(lifecycle_context)
    runs = [poll_until_terminal(client, run_id).json() for run_id in lifecycle_context.run_ids]
    assert [run["status"] for run in runs] == ["succeeded"] * len(runs), runs


@then("the log holds lines from the solver")
def _(lifecycle_context: LifecycleContext) -> None:
    lines = _body(lifecycle_context)["lines"]
    assert any(line["source"] == "solver" for line in lines), lines


@dataclass
class OrphanContext:
    state: Path
    parent: subprocess.Popen[bytes] | None = None


@pytest.fixture
def orphan_context(tmp_path: Path) -> Iterator[OrphanContext]:
    context = OrphanContext(state=tmp_path)
    yield context
    if context.parent is not None:
        context.parent.kill()
        context.parent.wait(timeout=_TIMEOUT_SECONDS)


def _wait_until(condition: Callable[[], bool]) -> None:
    deadline = time.monotonic() + _TIMEOUT_SECONDS
    while not condition():
        assert time.monotonic() < deadline, "the condition never held"
        time.sleep(0.05)


def _stops_growing(path: Path) -> bool:
    before = path.stat().st_size
    time.sleep(_QUIET_SECONDS)
    return path.stat().st_size == before


@given("a solve process that has started a child process of its own")
def _(orphan_context: OrphanContext) -> None:
    orphan_context.parent = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "tz_ps_testing.solve_process_parent",
            str(orphan_context.state),
            solve_process_parent.WITH_A_CHILD,
        ]
    )
    _wait_until((orphan_context.state / solve_process_parent.HEARTBEAT).exists)
    _wait_until((orphan_context.state / stand_ins.CHILD_HEARTBEAT).exists)


@when("the process that started the solve process is killed with SIGKILL")
def _(orphan_context: OrphanContext) -> None:
    assert orphan_context.parent is not None
    orphan_context.parent.kill()
    orphan_context.parent.wait(timeout=_TIMEOUT_SECONDS)


@then("the solve process and its child are no longer running")
def _(orphan_context: OrphanContext) -> None:
    _wait_until(lambda: _stops_growing(orphan_context.state / solve_process_parent.HEARTBEAT))
    _wait_until(lambda: _stops_growing(orphan_context.state / stand_ins.CHILD_HEARTBEAT))


class _UnprovisionedStub:
    framework = STUB_FRAMEWORK

    def __init__(self, remedy: str) -> None:
        self._remedy = remedy

    def is_provisioned(self) -> bool:
        return False

    def find_provisioning_remedy(self) -> str | None:
        return self._remedy

    def solve(self, request: SolveRequest) -> NetworkHandover:
        raise AssertionError("a solver that is not provisioned is never asked to solve")


@given(
    parsers.parse(
        'a stub solver that is not provisioned, describes the remedy "{remedy}", and solves in '
        "a solve process"
    )
)
def _(
    stub_run_context: StubRunContext,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    remedy: str,
) -> None:
    settings = SolveProcessSettings(
        stand_ins.build_a_success,
        tmp_path / "solve-processes",
        stand_ins.ROOMY_MEMORY_LIMIT_BYTES,
        poll_seconds=0.05,
        grace_seconds=1.0,
    )
    stub_run_context.solvers.add_solver(LocalProcessSolver(_UnprovisionedStub(remedy), settings))
    start_composer_with(stub_run_context.solvers, monkeypatch)
    register(StubFramework(STUB_FRAMEWORK), monkeypatch)
    build_stub_network(stub_run_context)
    save_and_count(stub_run_context)
