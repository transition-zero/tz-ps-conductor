"""LocalSolveWorker — the in-process solve use-case: resolve a framework's solver,
compute, and record the outcome.

It runs ONLY in this process, driven by ``InProcessExecutor``. The remote path is a
different ``Executor`` that publishes a 'solve' event and receives a reply event via
the inbound seam (``Runner.mark_running`` / ``Runner.update_job_status``); it never
invokes this worker.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping

from tz_ps_dw_models import NetworkModel

from tz_ps_runner.domain.errors import SolveFailure, UnknownSolverError
from tz_ps_runner.domain.types import FailureReason, JobId, Outcome
from tz_ps_runner.ports.outbound.job_store import JobStore
from tz_ps_runner.ports.outbound.result_store import ResultStore
from tz_ps_runner.ports.outbound.solver import Solver
from tz_ps_runner.registry import SolverRegistry

logger = logging.getLogger(__name__)


class LocalSolveWorker:
    def __init__(self, solvers: SolverRegistry, results: ResultStore, jobs: JobStore) -> None:
        self._solvers = solvers
        self._results = results
        self._jobs = jobs

    def run(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        """Compute the solve and record its outcome. Never raises: it runs on a worker
        thread where an escape would be invisible and strand the job in RUNNING."""
        try:
            outcome = self._compute(job_id, model, params)
        except Exception as exc:
            logger.exception("solver failed for job %r", job_id)
            outcome = Outcome.failure(
                FailureReason.SOLVER_ERROR, detail=f"{type(exc).__name__}: {exc}"
            )

        try:
            self._jobs.record_outcome(job_id, outcome)
        except Exception:
            logger.exception("could not record the outcome for job %r", job_id)

    def _compute(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> Outcome:
        """Run the solve and translate its result — success or failure — into an Outcome."""
        try:
            solver = self._get_solver(model.framework_name)
            self._jobs.mark_running(job_id)
            results = solver.solve(model, params)
            return Outcome.success(self._results.put(results))
        except SolveFailure as failure:
            return Outcome.failure(failure.reason, failure.detail)
        except Exception as exc:
            return Outcome.failure(
                FailureReason.SOLVER_ERROR, detail=f"{type(exc).__name__}: {exc}"
            )

    def _get_solver(self, framework: str) -> Solver:
        # Translate every resolution failure into the one SolveFailure channel.
        try:
            solver = self._solvers.get(framework)
        except UnknownSolverError as exc:
            raise SolveFailure(FailureReason.NO_SOLVER_FOUND, detail=str(exc)) from exc
        if not solver.is_provisioned():
            raise SolveFailure(
                FailureReason.SOLVER_NOT_PROVISIONED,
                detail=f"the {framework} solver runtime is not installed",
            )
        return solver
