"""InProcessExecutor: fire the run callback off the caller's thread; non-blocking."""

from __future__ import annotations

from collections.abc import Callable, Mapping

from tz_ps_models import NetworkModel, SolveResult
from tz_ps_runner import InProcessExecutor, JobStatus, Runner


class _OkSolver:
    framework = "faux"

    def is_provisioned(self) -> bool:
        return True

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> SolveResult:
        return SolveResult(network=model, objective=1.0)


def test_solve_is_non_blocking(runner: Runner) -> None:
    # A deferring spawn: solve() returns with the job still SUBMITTED — proof it
    # did not run the work inline.
    runner.solvers.register(_OkSolver())
    deferred: list[Callable[[], None]] = []
    executor = InProcessExecutor(runner.worker, spawn=deferred.append)
    job_id = runner.jobs.create().job_id

    executor.solve(job_id, NetworkModel(name="n", framework_name="faux"), {})

    submitted = runner.jobs.get(job_id)
    assert submitted is not None
    assert submitted.status is JobStatus.SUBMITTED
    assert len(deferred) == 1

    deferred[0]()  # now run it

    done = runner.jobs.get(job_id)
    assert done is not None
    assert done.status is JobStatus.SUCCEEDED
