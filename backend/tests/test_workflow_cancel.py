"""A cancel during a solve stops the solve, and no later step runs.

Decision 6 of #1439 refines decision 5 of #966, which let the solve run to its end and keep
its result. The solve step now watches its run's cancel mark and cancels the network run, so
a modeller's cancel does not wait out a long solve.
"""

from __future__ import annotations

import threading
from collections.abc import Iterator

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import StorageConfig
from tz_ps_models import NetworkRef, ObjectKey, StepStatus, WorkflowRunStatus
from tz_ps_ports import (
    NetworkHandover,
    ObjectStore,
    SolveCancelledError,
    SolverDependencies,
    SolveRequest,
)
from tz_ps_runner import SolverRegistry
from tz_ps_solver_pypsa import PyPSASolver
from tz_ps_testing.workflow_runs import (
    RUN_PROJECT,
    RUN_SECONDS,
    get_finished_run,
    list_step_keys_and_statuses,
)
from tz_ps_workflow import Output, Var, Workflow
from tz_ps_workflow.errors import StepOutputNotRecordedError
from tz_ps_workflow.steps import load, save, solve

from tests.support.waits import wait_until
from tz_ps_conductor import dependencies
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_HOURS = 24


class _GatedSolver(PyPSASolver):
    def __init__(self, solver_dependencies: SolverDependencies) -> None:
        super().__init__(solver_dependencies)
        self.started = threading.Event()
        self.released = threading.Event()
        self.left = threading.Event()

    def solve(self, request: SolveRequest) -> NetworkHandover:
        try:
            self.started.set()
            wait_until(self.released.is_set, "the test to open the solver's gate")
            # Without this the gate opens at the teardown of the fixture, and this solver then
            # starts a real solve while the test clears the dependencies it reads.
            if request.cancellation.is_cancelled():
                raise SolveCancelledError("the gated solve stopped because its run was cancelled")
            return super().solve(request)
        finally:
            self.left.set()


@pytest.fixture
def gated_solver(monkeypatch: pytest.MonkeyPatch) -> Iterator[_GatedSolver]:
    gates: list[_GatedSolver] = []

    def build(storage: StorageConfig, object_store: ObjectStore) -> SolverRegistry:
        solver_dependencies = dependencies.build_solver_dependencies(storage, object_store)
        solvers = SolverRegistry(solver_dependencies)
        gates.append(_GatedSolver(solver_dependencies))
        solvers.add_solver(gates[-1])
        return solvers

    monkeypatch.setattr(dependencies, "build_solvers", build)
    dependencies.get_runner()
    yield gates[0]
    gates[0].released.set()
    # The read of the cancel answers False once the store has closed, so a solver still in
    # the gate would start a real solve while the autouse teardown clears what it reads.
    if gates[0].started.is_set():
        wait_until(gates[0].left.is_set, "the gated solver to leave its gate")


def _save_enough_supply() -> NetworkRef:
    Project.create("Demo")
    network = Network(name="enough-supply", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = "Demo"
    network.timesteps = tuple(f"2030-01-01T{hour:02d}:00" for hour in range(_HOURS))
    network.add_component("Bus", "bus")
    network.add_component("Load", "demand", bus="bus", p_set=[60.0] * _HOURS)
    network.add_component("Generator", "gas", bus="bus", p_nom=110.0, marginal_cost=50.0)
    network.save(title="v1")
    return NetworkRef(project="Demo", name="enough-supply")


def test_a_cancel_during_a_solve_stops_the_solve_and_runs_no_later_step(
    gated_solver: _GatedSolver,
) -> None:
    # Arrange
    base = _save_enough_supply()
    workflow = (
        Workflow("solve-and-save")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("solve", solve)
        .add_step("save", save, Output("solve").network, as_new_version_of=Var("base"))
    )
    run = workflow.run(project=RUN_PROJECT, base=base)
    wait_until(gated_solver.started.is_set, "the gated solver to start")

    # Act
    # The gate stays shut, and the fixture opens it: a solver let go here can begin to write
    # its results before the step's next poll, and the run then refuses the cancel.
    run.cancel()
    waiting = str(run.get_status())
    get_finished_run(run, seconds=4 * RUN_SECONDS)

    # Assert
    assert waiting == "running, cancel requested"
    assert run.get_status().status is WorkflowRunStatus.CANCELLED
    assert list_step_keys_and_statuses(run) == [
        ("load", StepStatus.SUCCEEDED),
        ("solve", StepStatus.CANCELLED),
    ]
    with pytest.raises(StepOutputNotRecordedError):
        run.get_step_output("solve")
    assert len(Project.get("Demo").list_versions("enough-supply")) == 1
    assert _list_keys_under(f"workflow-run/{run.run_id}/solve/input") == []


def _list_keys_under(prefix: str) -> list[str]:
    object_store = dependencies.get_object_store()
    return [str(key) for key in object_store.iterate_keys_under(ObjectKey(prefix))]
