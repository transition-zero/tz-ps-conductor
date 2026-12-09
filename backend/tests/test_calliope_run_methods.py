from __future__ import annotations

import tz_ps_calliope
from tz_ps_models import OBJECTIVE
from tz_ps_ports import NetworkHandover, SolverDependencies, SolveRequest
from tz_ps_runner import SolverRegistry
from tz_ps_testing.fixtures import BuildDurableRunner
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor.network import Network


class _MethodRecordingSolver:
    framework = tz_ps_calliope.FRAMEWORK_NAME

    def __init__(self) -> None:
        self.methods: list[str] = []

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        self.methods.append(request.method)
        return write_solved_handover(request.output_handover, metadata={OBJECTIVE: 1.0})


def test_a_calliope_solve_naming_no_method_runs_plan(
    build_durable_runner: BuildDurableRunner,
) -> None:
    # Arrange
    solver = _MethodRecordingSolver()
    solvers = SolverRegistry(SolverDependencies(InMemoryObjectStore()))
    solvers.add_solver(solver)
    runner = build_durable_runner(solvers)

    # Act
    job = Network(name="n", framework=tz_ps_calliope.FRAMEWORK_NAME).solve(runner=runner)
    runner.build_attempt_completion(job.run_id).future.result(timeout=TIMEOUT_SECONDS)

    # Assert
    assert runner.get_run(job.run_id).method == "plan"
    assert solver.methods == ["plan"]
