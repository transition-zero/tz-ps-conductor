"""run_solve — resolve a framework's solver, compute, and record the outcome.

The shared "run a solve locally and record it" glue. An in-process or Celery
executor calls this (on a thread, or on a worker); a remote executor forwards
instead and never calls it. Every failure becomes a recorded Outcome rather than
a raised exception, because this runs off the caller's thread.
"""

from __future__ import annotations

from collections.abc import Mapping

from tz_ps_dw_models import NetworkModel

from tz_ps_runner.domain.errors import SolveFailure, UnknownSolverError
from tz_ps_runner.domain.types import FailureReason, JobId, Outcome
from tz_ps_runner.registry import solver_registry
from tz_ps_runner.service import mark_running, result_store, update_job_status


def run_solve(job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
    try:
        solver = solver_registry.get(model.framework)
    except UnknownSolverError as exc:
        update_job_status(job_id, Outcome.failure(FailureReason.NO_SOLVER_FOUND, detail=str(exc)))
        return

    if not solver.is_provisioned():
        update_job_status(
            job_id,
            Outcome.failure(
                FailureReason.SOLVER_NOT_PROVISIONED,
                detail=f"the {model.framework} solver runtime is not installed",
            ),
        )
        return

    mark_running(job_id)
    try:
        results = solver.solve(model, params)
    except SolveFailure as failure:
        update_job_status(job_id, Outcome.failure(failure.reason, failure.detail))
        return
    except Exception as exc:
        update_job_status(
            job_id,
            Outcome.failure(FailureReason.SOLVER_ERROR, detail=f"{type(exc).__name__}: {exc}"),
        )
        return

    update_job_status(job_id, Outcome.success(result_store().put(results)))
