"""The Runner — the composition root of the solve seam."""

from __future__ import annotations

import logging
import threading
from collections.abc import Mapping
from concurrent.futures import Future
from typing import NamedTuple

from pydantic import JsonValue
from tz_ps_datawarehouse import (
    NetworkNotFoundError,
    NetworkWarehouse,
    RunRequest,
    RunStore,
    UnknownResultError,
    VersionNotFoundError,
)
from tz_ps_models import (
    FailureReason,
    Job,
    JobStatus,
    NetworkKey,
    NetworkModel,
    NetworkRef,
    Outcome,
    RecordResult,
    Run,
    RunResult,
    RunView,
    VersionId,
)
from tz_ps_ports import Executor

from tz_ps_runner.errors import RunNotFinishedError
from tz_ps_runner.fold import results_of
from tz_ps_runner.handover import HandoverSpace
from tz_ps_runner.registry import SolverRegistry
from tz_ps_runner.worker import LocalSolveWorker

logger = logging.getLogger(__name__)


class AttemptCompletion(NamedTuple):
    """A future resolved with a run's terminal outcome, and the attempt it is keyed on."""

    job_id: str
    future: Future[Outcome]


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
        self._waiters: dict[str, Future[Outcome]] = {}
        self._waiters_lock = threading.Lock()
        # Public because the durable runtime takes it as the workflow's SolveWork.
        # We pass it self so it reports outcomes by calling back into mark_running /
        # update_job_status, the same inbound seam a remote executor's reply hits.
        self.worker = LocalSolveWorker(self.solvers, self.networks, self, handover)
        self.executor = executor

    def solve(
        self,
        model: NetworkModel,
        params: Mapping[str, JsonValue],
        *,
        network: NetworkRef | None = None,
        idempotency_key: str | None = None,
    ) -> str:
        """Record the solve, hand a job for it to the executor, and return the run's id.

        A run is what a caller addresses: status/outcome/result on this runner all take
        one, and the job attempting it stays inside. ``network`` records which stored
        network the solve is for, and is None for a model that was never saved.
        ``idempotency_key`` makes a retried submission return the first run instead of
        solving again; it raises IdempotencyConflictError if the key was used for
        another request. A key whose run already failed answers with that failed run
        and starts no further attempt: submit again with no key for a fresh run."""
        request = RunRequest(network=network, solve_params=dict(params))
        submission = self.runs.submit(request, idempotency_key=idempotency_key)
        if submission.is_new or self._awaits_dispatch(submission.job_id):
            self._dispatch(submission.job_id, model, params)
        return submission.run_id

    def _awaits_dispatch(self, job_id: str) -> bool:
        """An executor records the workflow before it enqueues, so no workflow id means
        nothing ever accepted the job."""
        attempt = self.runs.get_job(job_id)
        return attempt.status is JobStatus.SUBMITTED and attempt.workflow_id is None

    def _dispatch(self, job_id: str, model: NetworkModel, params: Mapping[str, JsonValue]) -> None:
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

    def latest_attempt(self, run_id: str) -> Job:
        return self.runs.latest_job(run_id)

    def get_run(self, run_id: str) -> Run:
        return self.runs.get(run_id)

    def list_runs(self, network: NetworkRef | None = None) -> list[RunView]:
        return self.runs.list(network)

    def status(self, run_id: str) -> JobStatus:
        return self.latest_attempt(run_id).status

    def outcome(self, run_id: str) -> Outcome | None:
        return self.latest_attempt(run_id).outcome

    def run_for(self, job_id: str) -> Run:
        return self.runs.get(self.runs.get_job(job_id).run_id)

    def result(self, run_id: str) -> RunResult:
        """The solved results, read out of the version the run authored."""
        # Results key to the run, so a further attempt must not hide them.
        run = self.get_run(run_id)
        if run.finished_at is None:
            raise RunNotFinishedError(run_id, self.status(run_id).value)
        if run.network is None:
            # It finished; there was simply no stored network for it to author.
            raise UnknownResultError(run_id)
        key = NetworkKey(project=run.network.project, name=run.network.name)
        version = run.output_version_id or self._version_authored_by(run_id, key)
        if version is None:
            raise UnknownResultError(run_id)
        try:
            authored = self.networks.get_version(key, version_id=version)
        except (NetworkNotFoundError, VersionNotFoundError) as gone:
            # The run succeeded and the version it wrote has since been deleted, which
            # is what "results expired" means now that results are that version.
            raise UnknownResultError(run_id) from gone
        return results_of(authored.network)

    def _version_authored_by(self, run_id: str, key: NetworkKey) -> VersionId | None:
        """A redelivered completion carries an outcome and no version, so the run names
        none while the version it wrote is still in the network's history."""
        try:
            history = self.networks.get_history(key)
        except NetworkNotFoundError:
            return None
        return next(
            (info.version_id for info in reversed(history) if info.authoring_run_id == run_id),
            None,
        )

    def completion_of(self, run_id: str) -> AttemptCompletion:
        """A thread-safe future resolved with the run's terminal outcome by the
        completion seam (``update_job_status``); pre-resolved if it already finished.

        Keyed by the attempt, because that is what a completion reports. The store read
        is inside the lock, which is what stops a completion landing between the read and
        the registration and resolving nothing.
        """
        with self._waiters_lock:
            attempt = self.latest_attempt(run_id)
            if attempt.outcome is None:
                waiter = self._waiters.setdefault(attempt.job_id, Future())
                return AttemptCompletion(attempt.job_id, waiter)
        return AttemptCompletion(attempt.job_id, _resolved(attempt.outcome))

    def discard_waiter(self, job_id: str) -> None:
        """Drop a waiter the poll fallback, not the completion event, woke."""
        with self._waiters_lock:
            self._waiters.pop(job_id, None)

    def _notify_waiter(self, job_id: str) -> None:
        with self._waiters_lock:
            waiter = self._waiters.pop(job_id, None)
        outcome = self.runs.get_job(job_id).outcome
        if waiter is not None and outcome is not None:
            waiter.set_result(outcome)

    def mark_running(self, job_id: str) -> JobStatus:
        """The inbound seam's 'started' entry point; returns the status after the attempt.

        RUNNING when applied; the terminal status if a late 'started' arrived after
        the job already finished (see RunStore.mark_running)."""
        return self.runs.mark_running(job_id)

    def update_job_status(
        self, job_id: str, outcome: Outcome, *, output_version_id: VersionId | None = None
    ) -> RecordResult:
        """The inbound seam's completion entry point; reports the disposition
        (see RunStore.record_outcome). Idempotent on redelivery."""
        record_result = self.runs.record_outcome(
            job_id, outcome, output_version_id=output_version_id
        )
        self._notify_waiter(job_id)
        return record_result


def _resolved(outcome: Outcome) -> Future[Outcome]:
    future: Future[Outcome] = Future()
    future.set_result(outcome)
    return future
