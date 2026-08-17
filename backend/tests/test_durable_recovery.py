"""The child is killed outright while its solver is genuinely mid-solve — no cleanup,
no teardown, nothing flushed — and a second runtime is then launched in this process
against the same SQLite files.
"""

from __future__ import annotations

import subprocess
import sys
import time
from collections.abc import Callable, Iterator, Mapping
from pathlib import Path

import pytest
from tz_ps_datawarehouse import StorageConfig
from tz_ps_datawarehouse.adapters.outbound.duckdb_result_warehouse import (
    DuckDbResultWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore
from tz_ps_durable_runner import (
    DbosExecutor,
    DurableConfig,
    DurableRuntime,
    launch,
    shutdown,
    workflows_url,
)
from tz_ps_models import JobStatus, NetworkModel, RunId, RunResult
from tz_ps_runner import Runner, SolverRegistry

from tests.support.durable_child import ATTEMPTS, FRAMEWORK, RUN_ID, SENTINEL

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

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> RunResult:
        with (self._state_dir / ATTEMPTS).open("a") as log:
            log.write("recovered\n")
        return RunResult(framework_name=model.framework_name)


@pytest.fixture
def relaunch(tmp_path: Path) -> Iterator[Callable[[], Runner]]:
    """Build a second durable runtime over the same state the child left behind."""

    def _relaunch() -> Runner:
        solvers = SolverRegistry()
        solvers.register(CompletingSolver(tmp_path))
        storage = StorageConfig(root_path=str(tmp_path))
        jobs = SqliteJobStore(storage.jobs_url())
        config = DurableConfig()
        runner = Runner(
            run_store=SqliteRunStore(storage.jobs_url()),
            job_store=jobs,
            result_warehouse=DuckDbResultWarehouse(storage.results_path()),
            solvers=solvers,
            executor=DbosExecutor(jobs, config.retry_policy()),
        )
        launch(
            DurableRuntime(
                system_database_url=workflows_url(storage),
                work=runner.worker,
                completion=runner,
                config=config,
            )
        )
        return runner

    yield _relaunch
    shutdown()


def _wait_until(predicate: Callable[[], bool]) -> None:
    deadline = time.monotonic() + _TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.02)
    raise AssertionError("condition not met within timeout")


def _kill_child_mid_solve(state_dir: Path) -> RunId:
    child = subprocess.Popen([sys.executable, str(_CHILD), str(state_dir)])
    try:
        _wait_until((state_dir / SENTINEL).exists)
    finally:
        # kill(), not terminate(): SIGTERM would let handlers run and buffers flush.
        child.kill()
    child.wait(timeout=_TIMEOUT_SECONDS)
    return RunId((state_dir / RUN_ID).read_text())


def test_a_solve_killed_mid_flight_completes_after_a_restart(
    tmp_path: Path, relaunch: Callable[[], Runner]
) -> None:
    run_id = _kill_child_mid_solve(tmp_path)
    assert SqliteRunStore(StorageConfig(root_path=str(tmp_path)).jobs_url()).exists(run_id)

    runner = relaunch()

    _wait_until(lambda: runner.outcome(run_id) is not None)
    assert runner.status(run_id) is JobStatus.SUCCEEDED, runner.outcome(run_id)


def test_the_recovered_solve_is_a_second_attempt(
    tmp_path: Path, relaunch: Callable[[], Runner]
) -> None:
    run_id = _kill_child_mid_solve(tmp_path)

    runner = relaunch()
    _wait_until(lambda: runner.outcome(run_id) is not None)

    # Two entries means the solver itself ran again, not that a stale record was
    # re-read.
    assert (tmp_path / ATTEMPTS).read_text().splitlines() == ["child", "recovered"]


def test_the_job_survives_the_kill_as_non_terminal(tmp_path: Path) -> None:
    run_id = _kill_child_mid_solve(tmp_path)
    jobs_url = StorageConfig(root_path=str(tmp_path)).jobs_url()

    attempt = SqliteJobStore(jobs_url).list(run_id)[-1]

    assert attempt.status is not JobStatus.SUCCEEDED
    assert attempt.outcome is None
