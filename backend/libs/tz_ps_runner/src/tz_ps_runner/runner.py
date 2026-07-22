"""The Runner — the composition root of the solve seam."""

from __future__ import annotations

import logging
from collections.abc import Mapping

from tz_ps_dw_models import NetworkModel

from tz_ps_runner.adapters.outbound.in_memory_job_store import InMemoryJobStore
from tz_ps_runner.adapters.outbound.in_memory_result_store import InMemoryResultStore
from tz_ps_runner.adapters.outbound.inprocess_executor import InProcessExecutor
from tz_ps_runner.domain.handle import JobHandle
from tz_ps_runner.domain.types import FailureReason, JobId, JobStatus, Outcome, RecordResult
from tz_ps_runner.ports.outbound.executor import Executor
from tz_ps_runner.ports.outbound.job_store import JobStore
from tz_ps_runner.ports.outbound.result_store import ResultStore
from tz_ps_runner.registry import SolverRegistry
from tz_ps_runner.worker import LocalSolveWorker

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
        # The in-process solve use-case; public so inline-executor wiring can reuse it.
        self.worker = LocalSolveWorker(self.solvers, self.results, self.jobs)
        self.executor: Executor = executor or InProcessExecutor(self.worker)

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> JobHandle:
        """Create a job, hand it to the executor, and return its handle."""
        job_id = self.jobs.create()
        try:
            self.executor.solve(job_id, model, params)
        except Exception as exc:
            # The executor couldn't even accept the work; record it and move on.
            logger.exception("executor failed to accept job %r", job_id)
            self.update_job_status(
                job_id,
                Outcome.failure(
                    FailureReason.DISPATCH_ERROR, detail=f"{type(exc).__name__}: {exc}"
                ),
            )
        return JobHandle(job_id=job_id, jobs=self.jobs, results=self.results)

    def mark_running(self, job_id: JobId) -> JobStatus:
        """The inbound seam's 'started' entry point; returns the status after the attempt.

        RUNNING when applied; the terminal status if a late 'started' arrived after
        the job already finished (see JobStore.mark_running)."""
        return self.jobs.mark_running(job_id)

    def update_job_status(self, job_id: JobId, outcome: Outcome) -> RecordResult:
        """The inbound seam's completion entry point; reports the disposition
        (see JobStore.record_outcome). Idempotent on redelivery."""
        return self.jobs.record_outcome(job_id, outcome)

    def reset(self) -> None:
        """Restore fresh stores, registry, worker, and the default executor. For tests."""
        self.jobs = InMemoryJobStore()
        self.results = InMemoryResultStore()
        self.solvers = SolverRegistry()
        # Rebuild the worker: it captured the previous stores by reference.
        self.worker = LocalSolveWorker(self.solvers, self.results, self.jobs)
        self.executor = InProcessExecutor(self.worker)


# The ambient default; the inbound seam (webhooks) and default executor target it.
runner = Runner()
