"""The child is killed outright while its solver is genuinely mid-solve — no cleanup,
no teardown, nothing flushed — and a second runtime is then launched in this process
against the same SQLite files. The second runtime has an executor id of its own, so it
continues the child's solve through the take-over, which calls DBOS's private
``_recover_pending_workflows``: a DBOS upgrade must pass these tests.
"""

from __future__ import annotations

import subprocess
import sys
import time
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
import tz_ps_calliope  # noqa: F401  (registers the framework, as discovery would)
from tz_ps_datawarehouse import (
    StorageConfig,
    build_heartbeat_store,
    build_solved_network_writer,
    build_workflow_run_store,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_durable_runner import (
    DbosExecutor,
    DurableConfig,
    DurableRuntime,
    build_workflows_url,
    start_durable_runtime,
    stop_durable_runtime,
)
from tz_ps_models import OBJECTIVE, JobStatus
from tz_ps_ports import NetworkHandover, Solver, SolverDependencies, SolveRequest
from tz_ps_runner import HandoverSpace, Runner, SolverRegistry
from tz_ps_solver_calliope import CalliopeSolver
from tz_ps_testing.solved_handover import write_solved_handover

from tests.support import durable_calliope_child
from tests.support.durable_child import ATTEMPTS, FRAMEWORK, RUN_ID, SENTINEL
from tz_ps_composer.dependencies import build_object_store, get_warehouse

_CHILD = Path(__file__).parent / "support" / "durable_child.py"
_CALLIOPE_CHILD = Path(__file__).parent / "support" / "durable_calliope_child.py"
_TIMEOUT_SECONDS = 60.0

pytestmark = pytest.mark.slow


class CompletingSolver:
    """The recovered attempt: the child's framework, but this one returns."""

    framework = FRAMEWORK

    def __init__(self, state_dir: Path) -> None:
        self._state_dir = state_dir

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        with (self._state_dir / ATTEMPTS).open("a") as log:
            log.write("recovered\n")
        return write_solved_handover(request.output_handover)


class RecordingCalliopeSolver(CalliopeSolver):
    """The recovered attempt of a Calliope run: the real solver, noting where it writes."""

    def __init__(self, dependencies: SolverDependencies, state_dir: Path) -> None:
        super().__init__(dependencies)
        self._state_dir = state_dir

    def solve(self, request: SolveRequest) -> NetworkHandover:
        durable_calliope_child.record_output_handover(self._state_dir, request.output_handover)
        return super().solve(request)


Relaunch = Callable[..., Runner]


@pytest.fixture
def relaunch(tmp_path: Path) -> Iterator[Relaunch]:
    """Build a second durable runtime over the same state the child left behind, with
    the solver ``build_solver`` makes from the store, or one that completes at once."""

    def _relaunch(build_solver: Callable[[SolverDependencies], Solver] | None = None) -> Runner:
        storage = StorageConfig(root_path=str(tmp_path))
        store = build_object_store(storage)
        dependencies = SolverDependencies(store)
        solvers = SolverRegistry(dependencies)
        solvers.add_solver(
            build_solver(dependencies) if build_solver else CompletingSolver(tmp_path)
        )
        runs = SqliteRunStore(storage.jobs_url)
        config = DurableConfig(heartbeat_seconds=0.1, takeover_seconds=1.0)
        runner = Runner(
            run_store=runs,
            networks=get_warehouse().networks,
            projects=get_warehouse().projects,
            solvers=solvers,
            executor=DbosExecutor(runs, config.retry_policy, config.storage_retry_policy),
            handover=HandoverSpace(store, build_solved_network_writer(storage)),
        )
        start_durable_runtime(
            DurableRuntime(
                system_database_url=build_workflows_url(storage),
                heartbeats=build_heartbeat_store(storage),
                workflow_run_store=build_workflow_run_store(storage),
                work=runner.worker,
                config=config,
            )
        )
        return runner

    yield _relaunch
    stop_durable_runtime()


def _wait_until(predicate: Callable[[], bool]) -> None:
    deadline = time.monotonic() + _TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.02)
    raise AssertionError("condition not met within timeout")


def _kill_child_mid_solve(state_dir: Path, child_script: Path = _CHILD) -> str:
    child = subprocess.Popen([sys.executable, str(child_script), str(state_dir)])
    try:
        _wait_until((state_dir / SENTINEL).exists)
    finally:
        # kill(), not terminate(): SIGTERM would let handlers run and buffers flush.
        child.kill()
    child.wait(timeout=_TIMEOUT_SECONDS)
    return (state_dir / RUN_ID).read_text()


def test_a_solve_killed_mid_flight_completes_after_a_restart(
    tmp_path: Path, relaunch: Relaunch
) -> None:
    run_id = _kill_child_mid_solve(tmp_path)
    assert SqliteRunStore(StorageConfig(root_path=str(tmp_path)).jobs_url).exists(run_id)

    runner = relaunch()

    _wait_until(lambda: runner.find_outcome(run_id) is not None)
    assert runner.get_status(run_id) is JobStatus.SUCCEEDED, runner.find_outcome(run_id)


def test_the_recovered_solve_is_a_second_attempt(tmp_path: Path, relaunch: Relaunch) -> None:
    run_id = _kill_child_mid_solve(tmp_path)

    runner = relaunch()
    _wait_until(lambda: runner.find_outcome(run_id) is not None)

    # Two entries means the solver itself ran again, not that a stale record was
    # re-read.
    assert (tmp_path / ATTEMPTS).read_text().splitlines() == ["child", "recovered"]


def test_the_job_survives_the_kill_as_non_terminal(tmp_path: Path) -> None:
    run_id = _kill_child_mid_solve(tmp_path)
    jobs_url = StorageConfig(root_path=str(tmp_path)).jobs_url

    attempt = SqliteRunStore(jobs_url).get_latest_job(run_id)

    assert attempt.status is not JobStatus.SUCCEEDED
    assert attempt.outcome is None


def _solve_uninterrupted() -> float:
    import calliope.model

    model = calliope.model.read_netcdf(durable_calliope_child.FIXTURE)
    model.build(backend="highs")
    model.solve()
    return float(model.results[model.config.build.objective])


@pytest.mark.calliope
def test_a_calliope_run_killed_mid_solve_resumes_and_rewrites_the_same_handover(
    tmp_path: Path, relaunch: Relaunch
) -> None:
    run_id = _kill_child_mid_solve(tmp_path, _CALLIOPE_CHILD)

    runner = relaunch(lambda dependencies: RecordingCalliopeSolver(dependencies, tmp_path))
    _wait_until(lambda: runner.find_outcome(run_id) is not None)

    assert runner.get_status(run_id) is JobStatus.SUCCEEDED, runner.find_outcome(run_id)
    killed, recovered = (tmp_path / durable_calliope_child.HANDOVERS).read_text().splitlines()
    assert recovered == killed
    objective = runner.get_result(run_id).attribute(OBJECTIVE)
    assert objective == pytest.approx(_solve_uninterrupted(), rel=1e-6)
