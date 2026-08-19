"""LocalSolveWorker — the in-process solve use-case: resolve a framework's solver,
compute, and report the outcome.

It reports through the same inbound seam as the remote path (``mark_running`` /
``update_job_status``), so job completion has exactly one definition. The remote path
is a different ``Executor`` that publishes a 'solve' event and receives a reply event
via that seam; it never invokes this worker.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Protocol

from tz_ps_datawarehouse import ResultWarehouse
from tz_ps_models import (
    FailureReason,
    JobId,
    JobStatus,
    NetworkModel,
    Outcome,
    RecordResult,
    RunId,
    RunResult,
)
from tz_ps_ports import SolveFailure, Solver, TransientSolveError

from tz_ps_runner.errors import UnknownSolverError
from tz_ps_runner.registry import SolverRegistry

logger = logging.getLogger(__name__)


class JobLifecycle(Protocol):
    """The inbound seam the worker reports to: 'started' and 'finished'."""

    def run_of(self, job_id: JobId) -> RunId:
        """Which solve this job is an attempt at; results key to that, not to the
        attempt."""
        ...

    def mark_running(self, job_id: JobId) -> JobStatus: ...

    def update_job_status(self, job_id: JobId, outcome: Outcome) -> RecordResult: ...


class LocalSolveWorker:
    def __init__(
        self, solvers: SolverRegistry, results: ResultWarehouse, lifecycle: JobLifecycle
    ) -> None:
        self._solvers = solvers
        self._results = results
        self._lifecycle = lifecycle

    def run(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        """Compute the solve and report its outcome.

        Raises ``TransientSolveError`` without recording anything: the caller owns the
        retry, and a recorded outcome would make the job terminal. Every other failure
        is recorded, since an escape would strand the job in RUNNING.
        """
        try:
            outcome = self._compute(job_id, model, params)
        except TransientSolveError:
            raise
        except Exception as exc:
            logger.exception("solver failed for job %r", job_id)
            outcome = Outcome.failure(
                FailureReason.SOLVER_ERROR, detail=f"{type(exc).__name__}: {exc}"
            )

        try:
            self._lifecycle.update_job_status(job_id, outcome)
        except Exception:
            logger.exception("could not record the outcome for job %r", job_id)

    def _compute(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> Outcome:
        """Run the solve and translate its result — success or failure — into an Outcome."""
        try:
            solver = self._get_solver(model.framework_name)
            self._lifecycle.mark_running(job_id)
            results = solver.solve(model, params)
            self._publish(self._lifecycle.run_of(job_id), results)
            return Outcome.success()
        except TransientSolveError:
            raise
        except SolveFailure as failure:
            return Outcome.failure(failure.reason, failure.detail)
        except Exception as exc:
            return Outcome.failure(
                FailureReason.SOLVER_ERROR, detail=f"{type(exc).__name__}: {exc}"
            )

    def _publish(self, run_id: RunId, results: RunResult) -> None:
        """The solve already returned, so anything failing here is storage, not the
        model, and reporting it as SOLVER_ERROR would read as a bad network."""
        try:
            self._results.put(run_id, results)
        except Exception as exc:
            raise SolveFailure(
                FailureReason.STORAGE_ERROR, detail=f"{type(exc).__name__}: {exc}"
            ) from exc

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
