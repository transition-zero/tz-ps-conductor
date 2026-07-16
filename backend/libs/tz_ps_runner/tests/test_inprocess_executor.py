"""InProcessExecutor: fire the run callback off the caller's thread; non-blocking."""

from __future__ import annotations

from collections.abc import Callable, Mapping

from tz_ps_dw_models import NetworkModel
from tz_ps_runner import InProcessExecutor, JobStatus, Runner


class _OkSolver:
    framework = "faux"

    def is_provisioned(self) -> bool:
        return True

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> object:
        return {"solved": model.name}


def _runner_with_solver() -> Runner:
    r = Runner()
    r.solvers.register(_OkSolver())
    return r


def test_inline_spawn_runs_the_solve_and_records_success() -> None:
    r = _runner_with_solver()
    executor = InProcessExecutor(r.run_solve, spawn=lambda work: work())
    job_id = r.jobs.create()

    executor.solve(job_id, NetworkModel(name="n", framework="faux"), {})

    job = r.jobs.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED


def test_solve_is_non_blocking() -> None:
    # A deferring spawn: solve() returns with the job still SUBMITTED — proof it
    # did not run the work inline.
    r = _runner_with_solver()
    deferred: list[Callable[[], None]] = []
    executor = InProcessExecutor(r.run_solve, spawn=deferred.append)
    job_id = r.jobs.create()

    executor.solve(job_id, NetworkModel(name="n", framework="faux"), {})

    submitted = r.jobs.get(job_id)
    assert submitted is not None
    assert submitted.status is JobStatus.SUBMITTED
    assert len(deferred) == 1

    deferred[0]()  # now run it

    done = r.jobs.get(job_id)
    assert done is not None
    assert done.status is JobStatus.SUCCEEDED
