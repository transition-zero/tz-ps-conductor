"""The Runner — the composition root of the solve seam."""

from __future__ import annotations

import logging
import threading
from collections.abc import Mapping
from concurrent.futures import Future

from pydantic import JsonValue
from tz_ps_datawarehouse import JobStore, ResultWarehouse, RunRequest, RunStore
from tz_ps_models import (
    FailureReason,
    Job,
    JobId,
    JobStatus,
    NetworkModel,
    NetworkRef,
    Outcome,
    RecordResult,
    Run,
    RunId,
    RunResult,
)
from tz_ps_ports import Executor

from tz_ps_runner.errors import JobNotFinishedError
from tz_ps_runner.registry import SolverRegistry
from tz_ps_runner.worker import LocalSolveWorker

logger = logging.getLogger(__name__)


class Runner:
    def __init__(
        self,
        *,
        run_store: RunStore,
        job_store: JobStore,
        result_warehouse: ResultWarehouse,
        executor: Executor,
        solvers: SolverRegistry | None = None,
    ) -> None:
        self.runs = run_store
        self.jobs = job_store
        self.results = result_warehouse
        self.solvers: SolverRegistry = solvers or SolverRegistry()
        self._waiters: dict[JobId, Future[Outcome]] = {}
        self._waiters_lock = threading.Lock()
        # Public because the durable runtime takes it as the workflow's SolveWork.
        # We pass it self so it reports outcomes by calling back into mark_running /
        # update_job_status, the same inbound seam a remote executor's reply hits.
        self.worker = LocalSolveWorker(self.solvers, self.results, self)
        self.executor = executor

    def solve(
        self,
        model: NetworkModel,
        params: Mapping[str, JsonValue],
        *,
        network: NetworkRef | None = None,
        idempotency_key: str | None = None,
    ) -> JobId:
        """Record the solve, hand a job for it to the executor, and return the job's id.

        Callers read the job back by calling status/outcome/result on this runner, so
        the stores stay hidden inside it. ``network`` records which stored network the
        solve is for, and is None for a model that was never saved. ``idempotency_key``
        makes a retried submission return the first solve's job instead of queueing a
        second; it raises IdempotencyConflictError if the key was used for another
        request."""
        request = RunRequest(network=network, solve_params=dict(params))
        claim = self.runs.create(request, idempotency_key=idempotency_key)
        if not claim.is_new:
            return self._latest_attempt_at(claim.run_id)
        return self._dispatch(self.jobs.create(claim.run_id), model, params)

    def _dispatch(
        self, job_id: JobId, model: NetworkModel, params: Mapping[str, JsonValue]
    ) -> JobId:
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

    def _latest_attempt_at(self, run_id: RunId) -> JobId:
        return self.jobs.list(run_id)[-1].job_id

    def get_run(self, run_id: RunId) -> Run:
        return self.runs.get(run_id)

    def list_runs(self, network: NetworkRef | None = None) -> list[Run]:
        return self.runs.list(network)

    def get_job(self, job_id: JobId) -> Job:
        return self.jobs.get(job_id)

    def list_jobs(self) -> list[Job]:
        return self.jobs.list()

    def status(self, job_id: JobId) -> JobStatus:
        """The current lifecycle status of a job."""
        return self.jobs.get(job_id).status

    def outcome(self, job_id: JobId) -> Outcome | None:
        """The terminal outcome of a job, or None until it finishes."""
        return self.jobs.get(job_id).outcome

    def run_of(self, job_id: JobId) -> RunId:
        """The inbound seam's view of which solve a job is an attempt at."""
        return self.jobs.get(job_id).run_id

    def result(self, job_id: JobId) -> RunResult:
        """The solved results; raises JobNotFinishedError unless the job has succeeded."""
        job = self.jobs.get(job_id)
        if job.outcome is None or not job.outcome.is_success:
            raise JobNotFinishedError(job_id, job.status.value)
        return self.results.get(job.run_id)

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
        if record_result is RecordResult.APPLIED and outcome.is_success:
            # Every completion path converges here, and the results are already stored
            # by the time it does, so this is where a run can honestly be called
            # finished.
            self.runs.finish(self.run_of(job_id))
        self._notify_waiter(job_id)
        return record_result
