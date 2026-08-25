"""The Runner — the composition root of the solve seam."""

from __future__ import annotations

import logging
import threading
from collections.abc import Mapping
from concurrent.futures import Future

from pydantic import JsonValue
from tz_ps_datawarehouse import (
    NetworkNotFoundError,
    NetworkWarehouse,
    RunNotFoundError,
    RunRequest,
    RunStore,
    UnknownResultError,
    VersionNotFoundError,
)
from tz_ps_models import (
    FailureReason,
    Job,
    JobId,
    JobStatus,
    NetworkKey,
    NetworkRef,
    Outcome,
    RecordResult,
    Run,
    RunId,
    RunResult,
    VersionId,
)
from tz_ps_ports import Executor

from tz_ps_runner.errors import RunNotFinishedError
from tz_ps_runner.fold import results_of
from tz_ps_runner.handover import HandoverSpace
from tz_ps_runner.registry import SolverRegistry
from tz_ps_runner.worker import LocalSolveWorker

logger = logging.getLogger(__name__)


class Runner:
    def __init__(
        self,
        *,
        run_store: RunStore,
        networks: NetworkWarehouse,
        executor: Executor,
        handover: HandoverSpace,
        solvers: SolverRegistry | None = None,
    ) -> None:
        self.runs = run_store
        self.networks = networks
        self.solvers: SolverRegistry = solvers or SolverRegistry()
        self._waiters: dict[JobId, Future[Outcome]] = {}
        self._waiters_lock = threading.Lock()
        # Public because the durable runtime takes it as the workflow's SolveWork.
        # We pass it self so it reports outcomes by calling back into mark_running /
        # update_job_status, the same inbound seam a remote executor's reply hits.
        self.worker = LocalSolveWorker(self.solvers, self.networks, self, handover)
        self.executor = executor

    def solve(
        self,
        network: NetworkRef,
        params: Mapping[str, JsonValue],
        *,
        idempotency_key: str | None = None,
    ) -> RunId:
        """Record the solve, hand a job for it to the executor, and return the run's id.

        A run is what a caller addresses: status/outcome/result on this runner all take
        one, and the job attempting it stays inside. ``network`` names the stored
        version to solve, and is required: the worker reads that version, and a model
        that was never saved has nowhere for its results to go either.

        ``idempotency_key`` makes a retried submission return the first run instead of
        solving again; it raises IdempotencyConflictError if the key was used for
        another request. A key whose run already failed answers with that failed run
        and starts no further attempt: submit again with no key for a fresh run."""
        request = RunRequest(network=network, solve_params=dict(params))
        submission = self.runs.submit(request, idempotency_key=idempotency_key)
        if submission.is_new or self._awaits_dispatch(submission.job_id):
            self._dispatch(submission.job_id, network, params)
        return submission.run_id

    def _awaits_dispatch(self, job_id: JobId) -> bool:
        """An executor records the workflow before it enqueues, so no workflow id means
        nothing ever accepted the job."""
        attempt = self.runs.get_job(job_id)
        return attempt.status is JobStatus.SUBMITTED and attempt.workflow_id is None

    def _dispatch(
        self, job_id: JobId, network: NetworkRef, params: Mapping[str, JsonValue]
    ) -> None:
        try:
            self.executor.solve(job_id, network, params)
        except Exception as exc:
            # The executor couldn't even accept the work; record it and move on.
            logger.exception("executor failed to accept job %r", job_id)
            self.update_job_status(
                job_id,
                Outcome.failure(
                    FailureReason.DISPATCH_ERROR, detail=f"{type(exc).__name__}: {exc}"
                ),
            )

    def latest_attempt(self, run_id: RunId) -> Job:
        """The job whose state is the run's; a retry makes a later one authoritative.

        Raises RunNotFoundError if there is no such run.
        """
        attempts = self.runs.list_jobs(run_id)
        if not attempts:
            # submit creates a run and its first job together, so no attempt means no run.
            raise RunNotFoundError(run_id)
        return attempts[-1]

    def get_run(self, run_id: RunId) -> Run:
        return self.runs.get(run_id)

    def list_runs(self, network: NetworkRef | None = None) -> list[Run]:
        return self.runs.list(network)

    def list_jobs(self) -> list[Job]:
        """Every attempt, in creation order, so a caller can index them by run."""
        return self.runs.list_jobs()

    def status(self, run_id: RunId) -> JobStatus:
        """The current lifecycle status of a run."""
        return self.latest_attempt(run_id).status

    def outcome(self, run_id: RunId) -> Outcome | None:
        """The terminal outcome of a run, or None until it finishes."""
        return self.latest_attempt(run_id).outcome

    def run_of(self, job_id: JobId) -> RunId:
        """The inbound seam's view of which solve a job is an attempt at."""
        return self.runs.get_job(job_id).run_id

    def run_for(self, job_id: JobId) -> Run:
        """The solve this job attempts, with the network and version it read."""
        return self.runs.get(self.run_of(job_id))

    def result(self, run_id: RunId) -> RunResult:
        """The solved results, read out of the version the run authored.

        There is no second store: a result is a value on a component, so the version
        holding it is the record of what the solve produced.

        Raises RunNotFinishedError unless the run has succeeded.
        """
        attempt = self.latest_attempt(run_id)
        if attempt.outcome is None or not attempt.outcome.is_success:
            raise RunNotFinishedError(run_id, attempt.status.value)
        run = self.runs.get(run_id)
        if run.network is None or run.output_version_id is None:
            raise RunNotFinishedError(run_id, attempt.status.value)
        key = NetworkKey(project=run.network.project, name=run.network.name)
        try:
            authored = self.networks.get_version(key, version_id=run.output_version_id)
        except (NetworkNotFoundError, VersionNotFoundError) as gone:
            # The run succeeded and the version it wrote has since been deleted, which
            # is what "results expired" means now that results are that version.
            raise UnknownResultError(run_id) from gone
        return results_of(authored.network)

    def terminal_future(self, run_id: RunId) -> Future[Outcome]:
        """A thread-safe future resolved with the run's terminal outcome by the
        completion seam (``update_job_status``); pre-resolved if it already finished.

        Keyed by the attempt, because that is what a completion reports.
        """
        attempt = self.latest_attempt(run_id)
        with self._waiters_lock:
            if attempt.outcome is None:
                return self._waiters.setdefault(attempt.job_id, Future())
        resolved: Future[Outcome] = Future()
        resolved.set_result(attempt.outcome)
        return resolved

    def discard_waiter(self, run_id: RunId) -> None:
        """Drop a waiter the poll fallback, not the completion event, woke."""
        with self._waiters_lock:
            self._waiters.pop(self.latest_attempt(run_id).job_id, None)

    def _notify_waiter(self, job_id: JobId) -> None:
        with self._waiters_lock:
            waiter = self._waiters.pop(job_id, None)
        outcome = self.runs.get_job(job_id).outcome
        if waiter is not None and outcome is not None:
            waiter.set_result(outcome)

    def mark_running(self, job_id: JobId) -> JobStatus:
        """The inbound seam's 'started' entry point; returns the status after the attempt.

        RUNNING when applied; the terminal status if a late 'started' arrived after
        the job already finished (see RunStore.mark_running)."""
        return self.runs.mark_running(job_id)

    def update_job_status(
        self, job_id: JobId, outcome: Outcome, *, output_version_id: VersionId | None = None
    ) -> RecordResult:
        """The inbound seam's completion entry point; reports the disposition
        (see RunStore.record_outcome). Idempotent on redelivery."""
        record_result = self.runs.record_outcome(
            job_id, outcome, output_version_id=output_version_id
        )
        self._notify_waiter(job_id)
        return record_result
