"""The Runner — the composition root of the solve seam.

Owns the job store, result store, solver registry, and executor, and exposes the
seam as methods. The module-level default ``runner`` gives zero-DI ergonomics
(``Network().solve()`` just works); tests construct a ``Runner`` or call ``reset``.
Swap wiring by assigning attributes, e.g. ``runner.executor = RemoteExecutor(...)``.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping

from tz_ps_dw_models import NetworkModel

from tz_ps_runner.adapters.outbound.in_memory_job_store import InMemoryJobStore
from tz_ps_runner.adapters.outbound.in_memory_result_store import InMemoryResultStore
from tz_ps_runner.adapters.outbound.inprocess_executor import InProcessExecutor
from tz_ps_runner.domain.errors import SolveFailure, UnknownSolverError
from tz_ps_runner.domain.handle import JobHandle
from tz_ps_runner.domain.types import FailureReason, JobId, Outcome
from tz_ps_runner.ports.outbound.executor import Executor
from tz_ps_runner.ports.outbound.job_store import JobStore
from tz_ps_runner.ports.outbound.result_store import ResultStore
from tz_ps_runner.ports.outbound.solver import Solver
from tz_ps_runner.registry import SolverRegistry

logger = logging.getLogger(__name__)


class Runner:
    def __init__(
        self,
        *,
        job_store: JobStore | None = None,
        result_store: ResultStore | None = None,
        executor: Executor | None = None,
        solvers: SolverRegistry | None = None,
    ) -> None:
        self.jobs: JobStore = job_store or InMemoryJobStore()
        self.results: ResultStore = result_store or InMemoryResultStore()
        self.solvers: SolverRegistry = solvers or SolverRegistry()
        self.executor: Executor = executor or InProcessExecutor(self.run_solve)

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> JobHandle:
        """Create a job, hand it to the executor, and return its handle."""
        job_id = self.jobs.create()
        try:
            self.executor.solve(job_id, model, params)
        except Exception as exc:
            # The executor couldn't even accept the work; record it and move on.
            self.update_job_status(
                job_id,
                Outcome.failure(
                    FailureReason.DISPATCH_ERROR, detail=f"{type(exc).__name__}: {exc}"
                ),
            )
        return JobHandle(job_id=job_id, jobs=self.jobs, results=self.results)

    def run_solve(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        """Resolve the framework's solver, compute, and record the outcome (never raises).

        Every job's path to a terminal state runs through here, on a worker thread
        where an escaping exception is invisible and would strand the job in RUNNING
        forever — so both halves are belt-and-braces guarded.
        """
        try:
            outcome = self._compute(job_id, model, params)
        except Exception as exc:
            # Reached only if building the Outcome itself failed, which a raise inside
            # _compute's own except clause would do. Its sibling handler cannot catch
            # that; this enclosing frame can.
            outcome = Outcome.failure(
                FailureReason.SOLVER_ERROR, detail=f"{type(exc).__name__}: {exc}"
            )

        try:
            self.update_job_status(job_id, outcome)
        except Exception:
            # Nothing left to record the failure *into* — log loudly rather than let
            # a store error kill the worker thread silently.
            logger.exception("could not record the outcome for job %r", job_id)

    def _compute(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> Outcome:
        """Run the solve and translate its result — success or failure — into an Outcome."""
        try:
            solver = self._get_solver(model.framework)
            self.mark_running(job_id)
            results = solver.solve(model, params)
            return Outcome.success(self.results.put(results))
        except SolveFailure as failure:
            return Outcome.failure(failure.reason, failure.detail)
        except Exception as exc:
            return Outcome.failure(
                FailureReason.SOLVER_ERROR, detail=f"{type(exc).__name__}: {exc}"
            )

    def _get_solver(self, framework: str) -> Solver:
        # Translate every resolution failure into the one SolveFailure channel.
        try:
            solver = self.solvers.get(framework)
        except UnknownSolverError as exc:
            raise SolveFailure(FailureReason.NO_SOLVER_FOUND, detail=str(exc)) from exc
        if not solver.is_provisioned():
            raise SolveFailure(
                FailureReason.SOLVER_NOT_PROVISIONED,
                detail=f"the {framework} solver runtime is not installed",
            )
        return solver

    def mark_running(self, job_id: JobId) -> None:
        """Advance a job to RUNNING; a solver reports this when work actually starts."""
        self.jobs.mark_running(job_id)

    def update_job_status(self, job_id: JobId, outcome: Outcome) -> None:
        """Record a job's outcome. The completion handler; idempotent on redelivery."""
        self.jobs.record_outcome(job_id, outcome)

    def reset(self) -> None:
        """Restore fresh stores, registry, and the default executor. For tests."""
        self.jobs = InMemoryJobStore()
        self.results = InMemoryResultStore()
        self.solvers = SolverRegistry()
        self.executor = InProcessExecutor(self.run_solve)


# The ambient default; the inbound seam (webhooks) and default executor target it.
runner = Runner()
