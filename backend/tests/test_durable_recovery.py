"""The claim in issue #93, tested: a solve interrupted by a hard process kill
still reaches a terminal outcome after a restart.

The child is SIGKILLed while its solver is genuinely mid-solve — no cleanup, no
teardown, nothing flushed — and a second runtime is then launched in this process
against the same SQLite files.
"""

from __future__ import annotations

import signal
import subprocess
import sys
import time
from collections.abc import Callable, Iterator, Mapping
from pathlib import Path

import pytest
from tz_ps_datawarehouse import InMemoryResultStore, StorageConfig
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
from tz_ps_durable_runner import DbosExecutor, launch, shutdown
from tz_ps_models import JobId, JobStatus, NetworkModel, SolveResult
from tz_ps_runner import Runner, SolverRegistry

from tests.support.durable_child import ATTEMPTS, FRAMEWORK, SENTINEL
from tz_ps_composer.durability import workflows_url

_CHILD = Path(__file__).parent / "support" / "durable_child.py"
_TIMEOUT_SECONDS = 60.0

pytestmark = pytest.mark.slow


class CompletingSolver:
    """The recovered attempt: same framework, but it finishes instead of blocking."""

    framework = FRAMEWORK

    def __init__(self, state_dir: Path) -> None:
        self._state_dir = state_dir

    def is_provisioned(self) -> bool:
        return True

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> SolveResult:
        with (self._state_dir / ATTEMPTS).open("a") as log:
            log.write("recovered\n")
        return SolveResult(network=model, objective=0.0)


@pytest.fixture
def relaunch(tmp_path: Path) -> Iterator[Callable[[], Runner]]:
    """Build a second durable runtime over the same state the child left behind."""

    def _relaunch() -> Runner:
        solvers = SolverRegistry()
        solvers.register(CompletingSolver(tmp_path))
        storage = StorageConfig(root_path=str(tmp_path))
        jobs = SqliteJobStore(storage.jobs_url())
        runner = Runner(
            job_store=jobs,
            result_store=InMemoryResultStore(),
            solvers=solvers,
            executor=DbosExecutor(jobs),
        )
        launch(workflows_url(storage), runner.worker)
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


def _kill_child_mid_solve(state_dir: Path) -> JobId:
    child = subprocess.Popen([sys.executable, str(_CHILD), str(state_dir)])
    try:
        _wait_until((state_dir / SENTINEL).exists)
    except AssertionError:
        child.kill()
        raise
    # SIGKILL, not terminate: no handler runs, nothing is flushed on the way out.
    child.send_signal(signal.SIGKILL)
    child.wait(timeout=_TIMEOUT_SECONDS)
    return JobId((state_dir / "job_id.txt").read_text())


def test_a_solve_killed_mid_flight_completes_after_a_restart(
    tmp_path: Path, relaunch: Callable[[], Runner]
) -> None:
    job_id = _kill_child_mid_solve(tmp_path)
    assert SqliteJobStore(StorageConfig(root_path=str(tmp_path)).jobs_url()).get(job_id) is not None

    runner = relaunch()

    _wait_until(lambda: runner.outcome(job_id) is not None)
    assert runner.status(job_id) is JobStatus.SUCCEEDED, runner.outcome(job_id)


def test_the_recovered_solve_is_a_second_attempt(
    tmp_path: Path, relaunch: Callable[[], Runner]
) -> None:
    job_id = _kill_child_mid_solve(tmp_path)

    runner = relaunch()
    _wait_until(lambda: runner.outcome(job_id) is not None)

    # DBOS re-ran the workflow from its checkpointed inputs rather than the domain
    # simply re-reading a stale record: the solver was entered twice.
    assert (tmp_path / ATTEMPTS).read_text().splitlines() == ["child", "recovered"]


def test_the_job_survives_the_kill_as_non_terminal(tmp_path: Path) -> None:
    job_id = _kill_child_mid_solve(tmp_path)

    # Before any recovery: the record is on disk and still open, which is what makes
    # the recovered completion land on a job the store recognises.
    job = SqliteJobStore(StorageConfig(root_path=str(tmp_path)).jobs_url()).get(job_id)

    assert job is not None
    assert job.status is not JobStatus.SUCCEEDED
    assert job.outcome is None
