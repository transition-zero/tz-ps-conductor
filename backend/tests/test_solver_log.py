"""A solve's output reaches the run store while the solve runs, on the durable path."""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path

import tz_ps_pypsa
from tz_ps_durable_runner import DurableConfig
from tz_ps_models import JobStatus, LogLine, LogSource
from tz_ps_ports import NetworkHandover, SolverDependencies, SolveRequest
from tz_ps_runner import Runner, SolverRegistry
from tz_ps_runner.solve_run import SolveRun
from tz_ps_testing.fixtures import BuildDurableRunner
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

from tz_ps_composer.network import Network

_TIMEOUT_SECONDS = 60.0
_EXAMPLE_3 = Path(__file__).parent / "fixtures" / "example_3.nc"
_CONCURRENT_SOLVES = DurableConfig().worker_concurrency


def _line(text: str) -> LogLine:
    return LogLine(at=datetime.now(UTC), source=LogSource.SOLVER, text=text)


def _texts(runner: Runner, run_id: str) -> list[str]:
    return [line.text for line in runner.runs.read_log(run_id, limit=1000).lines]


def _settled(run: SolveRun) -> SolveRun:
    run.runner.build_attempt_completion(run.run_id).future.result(timeout=_TIMEOUT_SECONDS)
    return run


def _wait_until(holds: Callable[[], bool]) -> bool:
    deadline = time.monotonic() + _TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        if holds():
            return True
        time.sleep(0.05)
    return False


def _registry_of(solver: object) -> SolverRegistry:
    solvers = SolverRegistry(SolverDependencies(InMemoryObjectStore()))
    solvers.add_solver(solver)  # type: ignore[arg-type]
    return solvers


class _BlockingSolver:
    framework = tz_ps_pypsa.FRAMEWORK_NAME

    def __init__(self, release: threading.Event) -> None:
        self._release = release

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        request.log.write([_line("Running HiGHS")])
        self._release.wait(_TIMEOUT_SECONDS)
        return write_solved_handover(request.output_handover)


def test_lines_are_stored_before_the_solve_finishes(
    build_durable_runner: BuildDurableRunner,
) -> None:
    # Arrange
    release = threading.Event()
    runner = build_durable_runner(_registry_of(_BlockingSolver(release)))

    # Act
    run = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME).solve(runner=runner)

    # Assert
    try:
        assert _wait_until(lambda: _texts(runner, run.run_id) == ["Running HiGHS"])
        assert run.get_status() is JobStatus.RUNNING
    finally:
        release.set()
    assert _settled(run).get_status() is JobStatus.SUCCEEDED


class _InterleavingSolver:
    """Each solve writes, then waits for the others, so every write lands while all
    four are solving."""

    framework = tz_ps_pypsa.FRAMEWORK_NAME

    def __init__(self) -> None:
        self._barrier = threading.Barrier(_CONCURRENT_SOLVES, timeout=_TIMEOUT_SECONDS)

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        for index in range(3):
            request.log.write([_line(f"{request.solve_id} line {index}")])
            self._barrier.wait()
        return write_solved_handover(request.output_handover)


def test_concurrent_solves_do_not_mix_their_lines(
    build_durable_runner: BuildDurableRunner,
) -> None:
    # Arrange
    runner = build_durable_runner(_registry_of(_InterleavingSolver()))
    networks = [
        Network(name=f"n{index}", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        for index in range(_CONCURRENT_SOLVES)
    ]

    # Act
    runs = [network.solve(runner=runner) for network in networks]

    # Assert
    for run in map(_settled, runs):
        assert run.get_status() is JobStatus.SUCCEEDED, run.find_outcome()
        assert _texts(runner, run.run_id) == [f"{run.run_id} line {index}" for index in range(3)]


def test_a_real_solve_stores_the_solvers_own_output(
    build_durable_runner: BuildDurableRunner,
) -> None:
    # Arrange
    solvers = SolverRegistry(SolverDependencies(InMemoryObjectStore()))
    solvers.discover()
    runner = build_durable_runner(solvers)
    network = Network.load_network_file(tz_ps_pypsa.FRAMEWORK_NAME, _EXAMPLE_3)

    # Act
    run = _settled(network.solve(runner=runner))

    # Assert
    assert run.get_status() is JobStatus.SUCCEEDED, run.find_outcome()
    lines = runner.runs.read_log(run.run_id, limit=1000).lines
    solver_texts = [line.text for line in lines if line.source is LogSource.SOLVER]
    assert any(text.startswith("Coefficient ranges") for text in solver_texts)
    assert any(text.startswith("Model status") for text in solver_texts)
    assert any(
        line.source is LogSource.LINOPY and "Solve problem using Highs solver" in line.text
        for line in lines
    )
