from __future__ import annotations

import importlib.metadata
import importlib.util
import json
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path

import pytest
from tz_ps_models import FailureReason, ObjectKey
from tz_ps_ports import (
    NetworkHandoverRecord,
    SolvedResponse,
    SolveError,
    SolveErrorResponse,
    SolverDependencies,
    SolveRequest,
    SolveRequestRecord,
    SolveResponse,
    TransientSolveError,
    TransientSolveErrorResponse,
)
from tz_ps_runner.registry import ENTRY_POINT_GROUP as SOLVER_ENTRY_POINT_GROUP

from tests.support.solve_process_parent import HEARTBEAT
from tz_ps_composer import dependencies, solve_process
from tz_ps_composer.compute_config import (
    DEFAULT_COMPUTE_MEMORY_LIMIT_BYTES,
    DEFAULT_SOLVE_MEMORY_LIMIT_BYTES,
)
from tz_ps_composer.dependencies import ENV_VAR
from tz_ps_composer.logging_config import LoggingConfig
from tz_ps_composer.solve_process import PARENT_GONE_EXIT_CODE, SOLVE_RUNTIME_ENTRY_POINT_GROUP

_PARENT = Path(__file__).parent / "support" / "solve_process_parent.py"
_TIMEOUT_SECONDS = 60.0
_QUIET_SECONDS = 1.0
_SMALL_LIMIT_BYTES = 256 * 1024**2
_requires_calliope = pytest.mark.skipif(
    importlib.util.find_spec("calliope") is None, reason="calliope runtime required"
)


class _ScriptedSolver:
    framework = "pypsa"

    def __init__(self, solve: Callable[[SolveRequest], object], events: list[str]) -> None:
        self._solve = solve
        self._events = events
        self.requests: list[SolveRequest] = []

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> object:
        self.requests.append(request)
        self._events.append("solve")
        return self._solve(request)


class _Registry:
    def __init__(self, solver: _ScriptedSolver) -> None:
        self.solver = solver
        self.dependencies: list[SolverDependencies] = []

    def __call__(self, dependencies: SolverDependencies) -> _Registry:
        self.dependencies.append(dependencies)
        return self

    def get_solver(self, framework: str) -> _ScriptedSolver:
        return self.solver


def _record(name: str) -> NetworkHandoverRecord:
    return NetworkHandoverRecord(
        topology=ObjectKey(f"{name}/topology.json"), series=ObjectKey(f"{name}/series.parquet")
    )


def _request() -> SolveRequestRecord:
    return SolveRequestRecord(
        framework="pypsa",
        solve_id="run-1",
        params={"time_limit": 60},
        input_handover=_record("input"),
        output_handover=_record("output"),
    )


def _solve_with(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, solve: Callable[[SolveRequest], object]
) -> tuple[SolveResponse, _Registry, list[str]]:
    """The memory limit is recorded, never applied: applying it would limit the test run."""
    events: list[str] = []
    registry = _Registry(_ScriptedSolver(solve, events))
    monkeypatch.setattr(solve_process, "SolverRegistry", registry)
    monkeypatch.setattr(
        solve_process, "_load_solve_runtime", lambda framework: events.append(f"load {framework}")
    )
    monkeypatch.setattr(
        solve_process, "limit_memory", lambda limit: events.append(f"limit {limit}")
    )
    return solve_process.solve(_request(), tmp_path), registry, events


def _raise(error: BaseException) -> Callable[[SolveRequest], object]:
    def _solve(request: SolveRequest) -> object:
        raise error

    return _solve


class TestSolve:
    def test_a_solve_that_returns_is_solved(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        result, _, _ = _solve_with(monkeypatch, tmp_path, lambda request: request.output_handover)

        assert result == SolvedResponse()

    def test_the_runtime_loads_before_the_limit_and_the_limit_before_the_solve(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        _, _, events = _solve_with(monkeypatch, tmp_path, lambda request: None)

        assert events == ["load pypsa", f"limit {DEFAULT_SOLVE_MEMORY_LIMIT_BYTES}", "solve"]

    def test_the_solver_is_given_the_request_and_its_handovers(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        _, registry, _ = _solve_with(monkeypatch, tmp_path, lambda request: None)

        (given,) = registry.solver.requests
        assert (given.solve_id, dict(given.params)) == ("run-1", {"time_limit": 60})
        assert (given.input_handover.as_record(), given.output_handover.as_record()) == (
            _record("input"),
            _record("output"),
        )

    def test_the_solve_spills_into_its_own_directory_under_the_query_limit(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        _, registry, _ = _solve_with(monkeypatch, tmp_path, lambda request: None)

        (dependencies,) = registry.dependencies
        assert dependencies.limits is not None
        assert (dependencies.limits.spill_directory, dependencies.limits.memory_limit_bytes) == (
            tmp_path,
            DEFAULT_COMPUTE_MEMORY_LIMIT_BYTES,
        )

    def test_running_out_of_memory_is_reported_against_the_limit(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        result, _, _ = _solve_with(monkeypatch, tmp_path, _raise(MemoryError()))

        assert result == SolveErrorResponse(
            reason=FailureReason.OUT_OF_MEMORY,
            detail="the solve went over its memory limit of 4.0 GiB",
        )

    def test_a_limit_below_a_gibibyte_is_described_in_mebibytes(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        compute = {"memory_limit_bytes": 128 * 1024**2, "solve_memory_limit_bytes": 256 * 1024**2}
        monkeypatch.setenv(ENV_VAR, json.dumps({"compute": compute}))

        result, _, _ = _solve_with(monkeypatch, tmp_path, _raise(MemoryError()))

        assert isinstance(result, SolveErrorResponse)
        assert result.detail == "the solve went over its memory limit of 256.0 MiB"

    def test_the_limit_is_the_configured_solve_limit(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        monkeypatch.setenv(
            ENV_VAR, json.dumps({"compute": {"solve_memory_limit_bytes": 8 * 1024**3}})
        )

        _, _, events = _solve_with(monkeypatch, tmp_path, lambda request: None)

        assert f"limit {8 * 1024**3}" in events

    def test_a_refusal_keeps_its_reason_and_detail(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        refusal = SolveError(FailureReason.INFEASIBLE, "pypsa solve warning: infeasible")

        result, _, _ = _solve_with(monkeypatch, tmp_path, _raise(refusal))

        assert result == SolveErrorResponse(
            reason=FailureReason.INFEASIBLE, detail="pypsa solve warning: infeasible"
        )

    def test_a_transient_failure_stays_transient(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        failure = TransientSolveError("the object store did not answer")

        result, _, _ = _solve_with(monkeypatch, tmp_path, _raise(failure))

        assert result == TransientSolveErrorResponse(detail="the object store did not answer")

    def test_any_other_failure_is_a_solver_error(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        result, _, _ = _solve_with(monkeypatch, tmp_path, _raise(RuntimeError("boom")))

        assert result == SolveErrorResponse(
            reason=FailureReason.SOLVER_ERROR, detail="RuntimeError: boom"
        )


class _Stop(Exception):
    pass


def test_the_stdin_watch_starts_before_the_request_is_read(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    events: list[str] = []

    def read_request(directory: Path) -> SolveRequestRecord:
        events.append("read")
        raise _Stop

    monkeypatch.setattr(solve_process, "exit_when_stdin_closes", lambda: events.append("watch"))
    monkeypatch.setattr(solve_process, "discover_frameworks", lambda: None)
    monkeypatch.setattr(solve_process, "read_request", read_request)

    # Act
    with pytest.raises(_Stop):
        solve_process.main(tmp_path)

    # Assert
    assert events == ["watch", "read"]


def test_a_registry_read_in_the_solve_process_opens_no_log_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    log_file = {"path": str(tmp_path / "composer.log")}
    monkeypatch.setenv(ENV_VAR, json.dumps({"logging": {"file": log_file}}))
    applied: list[LoggingConfig] = []

    def read_request(directory: Path) -> SolveRequestRecord:
        # What Framework.get calls in a process whose discovery is switched on.
        dependencies._discover_on_first_lookup()
        raise _Stop

    monkeypatch.setattr(solve_process, "exit_when_stdin_closes", lambda: None)
    monkeypatch.setattr(solve_process, "configure_logging", applied.append)
    monkeypatch.setattr(dependencies, "configure_logging", applied.append)
    monkeypatch.setattr(solve_process, "read_request", read_request)

    # Act
    with pytest.raises(_Stop):
        solve_process.main(tmp_path)

    # Assert
    assert [config.file for config in applied] == [None]


def _list_entry_point_names(group: str) -> list[str]:
    return sorted(entry_point.name for entry_point in importlib.metadata.entry_points(group=group))


def test_every_solver_declares_its_solve_runtime() -> None:
    assert _list_entry_point_names(SOLVE_RUNTIME_ENTRY_POINT_GROUP) == _list_entry_point_names(
        SOLVER_ENTRY_POINT_GROUP
    )


_LOAD_THE_SOLVE_RUNTIME = """
import sys
from tz_ps_ports import SolverDependencies
from tz_ps_runner import SolverRegistry
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_composer import solve_process
framework, library = sys.argv[1:]
solver = SolverRegistry(SolverDependencies(InMemoryObjectStore())).get_solver(framework)
before = library in sys.modules
solve_process._load_solve_runtime(solver.framework)
print(before, library in sys.modules)
"""


@pytest.mark.parametrize(
    ("framework", "library"),
    [("pypsa", "pypsa"), pytest.param("calliope", "calliope", marks=_requires_calliope)],
)
def test_loading_the_solve_runtime_imports_what_creating_the_solver_does_not(
    framework: str, library: str
) -> None:
    # In a process of its own, because this one has imported both already.
    completed = subprocess.run(
        [sys.executable, "-c", _LOAD_THE_SOLVE_RUNTIME, framework, library],
        capture_output=True,
        text=True,
        check=True,
        timeout=_TIMEOUT_SECONDS,
    )

    assert completed.stdout.strip() == "False True"


_ALLOCATE_OVER_THE_LIMIT = f"""
from tz_ps_composer.memory_limit import limit_memory
limit_memory({_SMALL_LIMIT_BYTES})
try:
    held = bytearray({4 * _SMALL_LIMIT_BYTES})
except MemoryError:
    raise SystemExit(0)
raise SystemExit(1)
"""


def test_an_allocation_over_the_limit_raises_memory_error() -> None:
    # In a process of its own, because the limit cannot be lifted once it applies.
    completed = subprocess.run(
        [sys.executable, "-c", _ALLOCATE_OVER_THE_LIMIT], timeout=_TIMEOUT_SECONDS, check=False
    )

    assert completed.returncode == 0


_WAIT_FOR_STDIN_TO_CLOSE = """
import time
from tz_ps_composer.solve_process import exit_when_stdin_closes
exit_when_stdin_closes()
time.sleep(60)
"""


def test_the_solve_process_exits_when_its_stdin_closes() -> None:
    process = subprocess.Popen(
        [sys.executable, "-c", _WAIT_FOR_STDIN_TO_CLOSE], stdin=subprocess.PIPE
    )
    assert process.stdin is not None

    process.stdin.close()

    assert process.wait(timeout=_TIMEOUT_SECONDS) == PARENT_GONE_EXIT_CODE


_LOAD_A_COMPILED_LIBRARY_WHILE_STDIN_IS_OPEN = """
from tz_ps_composer.solve_process import exit_when_stdin_closes
exit_when_stdin_closes()
import numpy
"""


def test_the_solve_process_loads_a_compiled_library_and_exits_while_its_stdin_is_open() -> None:
    # On Windows the C runtime of a loading library asks stdin for its type, which a read
    # waiting on the pipe blocks.
    process = subprocess.Popen(
        [sys.executable, "-c", _LOAD_A_COMPILED_LIBRARY_WHILE_STDIN_IS_OPEN],
        stdin=subprocess.PIPE,
    )
    try:
        assert process.wait(timeout=_TIMEOUT_SECONDS) == 0
    finally:
        process.kill()


def test_the_solve_process_exits_when_the_process_that_started_it_is_killed(
    tmp_path: Path,
) -> None:
    # Arrange
    heartbeat = tmp_path / HEARTBEAT
    parent = subprocess.Popen([sys.executable, str(_PARENT), str(tmp_path)])
    try:
        _wait_until(heartbeat.exists)

        # Act
        parent.kill()
        parent.wait(timeout=_TIMEOUT_SECONDS)

        # Assert
        _wait_until(lambda: _stops_growing(heartbeat))
    finally:
        parent.kill()


def _stops_growing(path: Path) -> bool:
    before = path.stat().st_size
    time.sleep(_QUIET_SECONDS)
    return path.stat().st_size == before


def _wait_until(condition: Callable[[], bool]) -> None:
    deadline = time.monotonic() + _TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        if condition():
            return
        time.sleep(0.05)
    raise AssertionError("the condition did not hold in time")
