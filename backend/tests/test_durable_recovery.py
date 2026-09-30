"""The child is killed outright while its solver is genuinely mid-solve — no cleanup,
no teardown, nothing flushed — and a second runtime is then launched in this process
against the same SQLite files.
"""

from __future__ import annotations

import subprocess
import sys
import time
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from tz_ps_datawarehouse import StorageConfig
from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore
from tz_ps_durable_runner import (
    DbosExecutor,
    DurableConfig,
    DurableRuntime,
    build_workflows_url,
    start_durable_runtime,
    stop_durable_runtime,
)
from tz_ps_models import JobStatus
from tz_ps_ports import NetworkHandover, SolverDependencies, SolveRequest
from tz_ps_runner import HandoverSpace, Runner, SolverRegistry
from tz_ps_testing.solved_handover import write_solved_handover

from tests.support.durable_child import ATTEMPTS, FRAMEWORK, RUN_ID, SENTINEL
from tz_ps_composer.dependencies import build_object_store, get_warehouse

_CHILD = Path(__file__).parent / "support" / "durable_child.py"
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


@pytest.fixture
def relaunch(tmp_path: Path) -> Iterator[Callable[[], Runner]]:
    """Build a second durable runtime over the same state the child left behind."""

    def _relaunch() -> Runner:
        storage = StorageConfig(root_path=str(tmp_path))
        store = build_object_store(storage)
        solvers = SolverRegistry(SolverDependencies(store))
        solvers.add_solver(CompletingSolver(tmp_path))
        runs = SqliteRunStore(storage.jobs_url)
        config = DurableConfig()
        runner = Runner(
            run_store=runs,
            networks=get_warehouse().networks,
            projects=get_warehouse().projects,
            solvers=solvers,
            executor=DbosExecutor(runs, config.retry_policy, config.storage_retry_policy),
            handover=HandoverSpace(store),
        )
        start_durable_runtime(
            DurableRuntime(
                system_database_url=build_workflows_url(storage),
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


def _kill_child_mid_solve(state_dir: Path) -> str:
    child = subprocess.Popen([sys.executable, str(_CHILD), str(state_dir)])
    try:
        _wait_until((state_dir / SENTINEL).exists)
    finally:
        # kill(), not terminate(): SIGTERM would let handlers run and buffers flush.
        child.kill()
    child.wait(timeout=_TIMEOUT_SECONDS)
    return (state_dir / RUN_ID).read_text()


def test_a_solve_killed_mid_flight_completes_after_a_restart(
    tmp_path: Path, relaunch: Callable[[], Runner]
) -> None:
    run_id = _kill_child_mid_solve(tmp_path)
    assert SqliteRunStore(StorageConfig(root_path=str(tmp_path)).jobs_url).exists(run_id)

    runner = relaunch()

    _wait_until(lambda: runner.find_outcome(run_id) is not None)
    assert runner.get_status(run_id) is JobStatus.SUCCEEDED, runner.find_outcome(run_id)


def test_the_recovered_solve_is_a_second_attempt(
    tmp_path: Path, relaunch: Callable[[], Runner]
) -> None:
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
