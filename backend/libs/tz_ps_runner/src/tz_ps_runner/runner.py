"""The Runner — the composition root of the solve seam.

It owns the job store, result store, solver registry, and executor, and exposes
the whole seam as methods rather than as free functions over module globals:

* ``solve`` — create a job, hand it to the executor, return a ``JobHandle``.
* ``run_solve`` — resolve the framework's solver, compute, and record the outcome
  (what an in-process/Celery executor runs).
* ``update_job_status`` / ``mark_running`` — the completion handlers an in-process
  solver or an inbound event adapter calls.

A module-level default instance, ``runner``, gives zero-DI ergonomics
(``Network().solve()`` just works); tests construct their own ``Runner`` or call
``reset``. Swap wiring by assigning attributes, e.g.
``runner.executor = RemoteExecutor(dispatch=...)``.
"""

from __future__ import annotations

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
        """Resolve the framework's solver, compute, and record the outcome.

        Runs wherever the executor puts it (a thread now, a worker later); every
        failure becomes a recorded Outcome rather than a raised exception.
        """
        try:
            solver = self._get_solver(model.framework)
            self.mark_running(job_id)
            results = solver.solve(model, params)
            outcome = Outcome.success(self.results.put(results))
        except SolveFailure as failure:
            outcome = Outcome.failure(failure.reason, failure.detail)
        except Exception as exc:
            outcome = Outcome.failure(
                FailureReason.SOLVER_ERROR, detail=f"{type(exc).__name__}: {exc}"
            )

        self.update_job_status(job_id, outcome)

    def _get_solver(self, framework: str) -> Solver:
        # Every resolution failure speaks one channel (SolveFailure), so run_solve
        # needs only one except-clause for the domain vocabulary.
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


# The ambient default the app uses; the inbound seam (webhooks) and the default
# in-process executor both target this instance.
runner = Runner()
