"""The Runner — the composition root of the solve seam."""

from __future__ import annotations

import logging
import threading
from collections.abc import Mapping
from concurrent.futures import Future

from tz_ps_datawarehouse import JobStore, UnknownJobError
from tz_ps_models import (
    FailureReason,
    Job,
    JobId,
    JobStatus,
    NetworkModel,
    NetworkRef,
    Outcome,
    RecordResult,
    SolveResult,
)
from tz_ps_ports import Executor, ResultStore

from tz_ps_runner.adapters.outbound.in_memory_job_store import InMemoryJobStore
from tz_ps_runner.adapters.outbound.in_memory_result_store import InMemoryResultStore
from tz_ps_runner.adapters.outbound.inprocess_executor import InProcessExecutor
from tz_ps_runner.errors import JobNotFinishedError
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
        self._waiters: dict[JobId, Future[Outcome]] = {}
        self._waiters_lock = threading.Lock()
        # The in-process solve use-case; public so inline-executor wiring can reuse it.
        # We pass it self so it reports outcomes by calling back into mark_running /
        # update_job_status, the same inbound seam a remote executor's reply hits.
        self.worker = LocalSolveWorker(self.solvers, self.results, self)
        self.executor: Executor = executor or InProcessExecutor(self.worker)

    def solve(
        self,
        model: NetworkModel,
        params: Mapping[str, object],
        *,
        network: NetworkRef | None = None,
        idempotency_key: str | None = None,
    ) -> JobId:
        """Create a job, hand it to the executor, and return its id.

        Callers read the job back by calling status/outcome/result on this runner, so
        the stores stay hidden inside it. ``network`` records which stored network the
        run is for, and is None for a model that was never saved. ``idempotency_key``
        makes a retried submission return the first job instead of queueing a second;
        it raises IdempotencyConflictError if the key was used for another network."""
        claim = self.jobs.create(network, idempotency_key=idempotency_key)
        if not claim.is_new:
            return claim.job_id
        job_id = claim.job_id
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
        return job_id

    def get_job(self, job_id: JobId) -> Job:
        return self._require_job(job_id)

    def list_jobs(self) -> list[Job]:
        return self.jobs.list_jobs()

    def status(self, job_id: JobId) -> JobStatus:
        """The current lifecycle status of a job."""
        return self._require_job(job_id).status

    def outcome(self, job_id: JobId) -> Outcome | None:
        """The terminal outcome of a job, or None until it finishes."""
        return self._require_job(job_id).outcome

    def result(self, job_id: JobId) -> SolveResult:
        """The solved results; raises JobNotFinishedError unless the job has succeeded."""
        outcome = self.outcome(job_id)
        if outcome is None or not outcome.is_success or outcome.result_ref is None:
            raise JobNotFinishedError(job_id, self.status(job_id).value)
        return self.results.get(outcome.result_ref)

    def _require_job(self, job_id: JobId) -> Job:
        job = self.jobs.get(job_id)
        if job is None:
            raise UnknownJobError(job_id)
        return job

    def terminal_future(self, job_id: JobId) -> Future[Outcome]:
        """A thread-safe future resolved with the job's terminal outcome by the
        completion seam (``update_job_status``); pre-resolved if it already finished."""
        with self._waiters_lock:
            outcome = self.outcome(job_id)
            if outcome is None:
                return self._waiters.setdefault(job_id, Future())
        resolved: Future[Outcome] = Future()
        resolved.set_result(outcome)
        return resolved

    def discard_waiter(self, job_id: JobId) -> None:
        """Drop a waiter the poll fallback, not the completion event, woke."""
        with self._waiters_lock:
            self._waiters.pop(job_id, None)

    def _notify_waiter(self, job_id: JobId) -> None:
        with self._waiters_lock:
            waiter = self._waiters.pop(job_id, None)
        outcome = self.outcome(job_id)
        if waiter is not None and outcome is not None:
            waiter.set_result(outcome)

    def mark_running(self, job_id: JobId) -> JobStatus:
        """The inbound seam's 'started' entry point; returns the status after the attempt.

        RUNNING when applied; the terminal status if a late 'started' arrived after
        the job already finished (see JobStore.mark_running)."""
        return self.jobs.mark_running(job_id)

    def update_job_status(self, job_id: JobId, outcome: Outcome) -> RecordResult:
        """The inbound seam's completion entry point; reports the disposition
        (see JobStore.record_outcome). Idempotent on redelivery."""
        record_result = self.jobs.record_outcome(job_id, outcome)
        self._notify_waiter(job_id)
        return record_result

    def reset(self) -> None:
        """Restore fresh stores, registry, worker, and the default executor. For tests."""
        self.jobs = InMemoryJobStore()
        self.results = InMemoryResultStore()
        self.solvers = SolverRegistry()
        with self._waiters_lock:
            self._waiters = {}
        # Rebuild the worker: it captured the previous stores by reference.
        self.worker = LocalSolveWorker(self.solvers, self.results, self)
        self.executor = InProcessExecutor(self.worker)
