"""A run names the method it runs, and a network solved with none takes its framework's
default."""

from __future__ import annotations

import pytest
import tz_ps_pypsa
from tz_ps_models import OBJECTIVE, UnknownMethodError
from tz_ps_ports import NetworkHandover, SolverDependencies, SolveRequest
from tz_ps_runner import Runner, SolverRegistry
from tz_ps_runner.solve_run import SolveRun
from tz_ps_testing.fixtures import BuildDurableRunner
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor.network import Network


class _MethodRecordingSolver:
    framework = tz_ps_pypsa.FRAMEWORK_NAME

    def __init__(self) -> None:
        self.methods: list[str] = []

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        self.methods.append(request.method)
        return write_solved_handover(request.output_handover, metadata={OBJECTIVE: 1.0})


def _build_runner(build: BuildDurableRunner, solver: _MethodRecordingSolver) -> Runner:
    solvers = SolverRegistry(SolverDependencies(InMemoryObjectStore()))
    solvers.add_solver(solver)
    return build(solvers)


def _settled(job: SolveRun) -> SolveRun:
    job.runner.build_attempt_completion(job.run_id).future.result(timeout=TIMEOUT_SECONDS)
    return job


def _network() -> Network:
    return Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)


def test_a_solve_naming_no_method_runs_the_framework_s_default_method(
    build_durable_runner: BuildDurableRunner,
) -> None:
    # Arrange
    solver = _MethodRecordingSolver()
    runner = _build_runner(build_durable_runner, solver)

    # Act
    job = _settled(_network().solve(runner=runner))

    # Assert
    assert runner.get_run(job.run_id).method == "optimize"
    assert solver.methods == ["optimize"]


def test_a_solve_keeps_the_method_it_names(build_durable_runner: BuildDurableRunner) -> None:
    # Arrange
    solver = _MethodRecordingSolver()
    runner = _build_runner(build_durable_runner, solver)

    # Act
    job = _settled(_network().solve(method="optimize", runner=runner))

    # Assert
    assert runner.get_run(job.run_id).method == "optimize"
    assert solver.methods == ["optimize"]


def test_a_method_the_framework_does_not_declare_is_refused_before_a_run_is_recorded(
    build_durable_runner: BuildDurableRunner,
) -> None:
    # Arrange
    runner = _build_runner(build_durable_runner, _MethodRecordingSolver())

    # Act
    with pytest.raises(UnknownMethodError):
        _network().solve(method="plan", runner=runner)

    # Assert
    assert runner.list_runs() == []
