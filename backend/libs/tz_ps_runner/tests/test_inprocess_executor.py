"""InProcessExecutor: fire the solve off the caller's thread; non-blocking."""

from __future__ import annotations

from collections.abc import Callable, Mapping

from tz_ps_dw_models import NetworkModel
from tz_ps_runner import (
    InProcessExecutor,
    JobStatus,
    job_store,
    solver_registry,
)


class _OkSolver:
    framework = "faux"

    def is_provisioned(self) -> bool:
        return True

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> object:
        return {"solved": model.name}


def test_inline_spawn_runs_the_solve_and_records_success() -> None:
    solver_registry.register(_OkSolver())
    executor = InProcessExecutor(spawn=lambda work: work())
    job_id = job_store().create()

    executor.solve(job_id, NetworkModel(name="n", framework="faux"), {})

    job = job_store().get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED


def test_solve_is_non_blocking() -> None:
    # A deferring spawn: solve() returns with the job still SUBMITTED — proof it
    # did not run the work inline.
    solver_registry.register(_OkSolver())
    deferred: list[Callable[[], None]] = []
    executor = InProcessExecutor(spawn=deferred.append)
    job_id = job_store().create()

    executor.solve(job_id, NetworkModel(name="n", framework="faux"), {})

    submitted = job_store().get(job_id)
    assert submitted is not None
    assert submitted.status is JobStatus.SUBMITTED
    assert len(deferred) == 1

    deferred[0]()  # now run it

    done = job_store().get(job_id)
    assert done is not None
    assert done.status is JobStatus.SUCCEEDED
