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
    ProjectWarehouse,
    RunFilter,
    RunRequest,
    RunStore,
    UnknownResultError,
    VersionNotFoundError,
)
from tz_ps_models import (
    FailureReason,
    Framework,
    Job,
    JobStatus,
    NetworkKey,
    NetworkRef,
    NetworkStatus,
    Outcome,
    RecordResult,
    Run,
    RunMeasurements,
    RunResult,
    RunView,
    SolveOptions,
    VersionId,
)
from tz_ps_models.framework import get_framework_or_fallback
from tz_ps_ports import Executor, SolveOptionsBuilder, SolverDependencies

from tz_ps_runner.errors import RunNotFinishedError, UnknownSolverError
from tz_ps_runner.fold import build_run_result
from tz_ps_runner.handover import HandoverSpace
from tz_ps_runner.registry import SolverRegistry
from tz_ps_runner.worker import LocalSolveWorker, read_current_key

logger = logging.getLogger(__name__)

_CANCELLED_BEFORE_START = "the run was cancelled before its solve started"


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
        projects: ProjectWarehouse,
        executor: Executor,
        handover: HandoverSpace,
        solvers: SolverRegistry | None = None,
    ) -> None:
        self.runs = run_store
        self.networks = networks
        self.projects = projects
        self.solvers: SolverRegistry = solvers or SolverRegistry(
            SolverDependencies(object_store=handover.object_store)
        )
        self._waiters: dict[str, Future[Outcome]] = {}
        self._waiters_lock = threading.Lock()
        # Public because the durable runtime takes it as the workflow's SolveSteps.
        # We pass it self so it reports outcomes by calling back into mark_running /
        # update_job_status, the same inbound seam a remote executor's reply hits.
        self.worker = LocalSolveWorker(
            self.solvers, self.networks, self.projects, self, handover, run_store
        )
        self.executor = executor

    def solve(
        self,
        network: NetworkRef,
        params: Mapping[str, JsonValue],
        *,
        idempotency_key: str | None = None,
    ) -> str:
        """Record the solve, hand a job for it to the executor, and return the run's id.

        A run is what a caller addresses: status/outcome/result on this runner all take
        one, and the job attempting it stays inside.

        ``idempotency_key`` makes a retried submission return the first run instead of
        solving again; it raises IdempotencyConflictError if the key was used for
        another request. A key whose run already failed answers with that failed run
        and starts no further attempt: submit again with no key for a fresh run."""
        request = RunRequest(network=network, solve_params=dict(params))
        submission = self.runs.submit(request, idempotency_key=idempotency_key)
        if submission.is_new or self._is_awaiting_dispatch(submission.job_id):
            self._submit_unless_refused(submission.job_id, network, params)
        return submission.run_id

    def _submit_unless_refused(
        self, job_id: str, network: NetworkRef, params: Mapping[str, JsonValue]
    ) -> None:
        try:
            problems = self._list_solve_problems(network)
        except Exception as failure:
            logger.exception("could not check job %r before dispatch", job_id)
            self.record_outcome(
                job_id,
                Outcome.build_failure(
                    FailureReason.DISPATCH_ERROR, detail=f"{type(failure).__name__}: {failure}"
                ),
            )
            return
        if problems:
            self.record_outcome(
                job_id, Outcome.build_failure(FailureReason.INVALID, detail="; ".join(problems))
            )
            return
        self._dispatch(job_id, network, params)

    def _list_solve_problems(self, network: NetworkRef) -> list[str]:
        """Reads the model only for a framework that declares checks of its own: the read
        makes a Python object of every number the version holds."""
        key = NetworkKey(project=network.project, name=network.name)
        try:
            record = self.networks.get_record(key, version_id=network.version_id)
            framework = get_framework_or_fallback(record.framework_name)
            if not _has_solve_checks_of_its_own(framework):
                return []
            model = self.networks.get_version(key, version_id=network.version_id).network
        except (NetworkNotFoundError, VersionNotFoundError):
            # The worker reports a network that is gone, as it does for one deleted later.
            return []
        return framework.list_solve_problems(model)

    def build_solve_options(self, framework_name: str) -> SolveOptions:
        """The options the framework declares, as its solver on this machine can honour
        them. Raises UnknownFrameworkError for a framework nothing registers."""
        declared = Framework.get(framework_name).solve_options
        try:
            solver = self.solvers.get_solver(framework_name)
        except UnknownSolverError:
            return declared
        if isinstance(solver, SolveOptionsBuilder):
            return solver.build_solve_options(declared)
        return declared

    def _is_awaiting_dispatch(self, job_id: str) -> bool:
        """An executor records the workflow before it enqueues, so no workflow id means
        nothing ever accepted the job."""
        attempt = self.runs.get_job(job_id)
        return attempt.status is JobStatus.SUBMITTED and attempt.workflow_id is None

    def _dispatch(self, job_id: str, network: NetworkRef, params: Mapping[str, JsonValue]) -> None:
        try:
            self.executor.submit_solve(job_id, network, params)
        except Exception as failure:
            # The executor couldn't even accept the work; record it and move on.
            logger.exception("executor failed to accept job %r", job_id)
            self.record_outcome(
                job_id,
                Outcome.build_failure(
                    FailureReason.DISPATCH_ERROR, detail=f"{type(failure).__name__}: {failure}"
                ),
            )

    def cancel(self, run_id: str) -> None:
        """A finished run is left as it is. A run whose job has not started is recorded
        cancelled here, so no solve starts; a running one records its own outcome when its
        solve stops, and the first outcome recorded wins. Raises RunNotFoundError."""
        job = self.runs.get_latest_job(run_id)
        if job.status.is_terminal:
            return
        if job.status is JobStatus.SUBMITTED:
            self.record_outcome(
                job.job_id,
                Outcome.build_failure(FailureReason.CANCELLED, detail=_CANCELLED_BEFORE_START),
            )
        self.executor.cancel_solve(job.job_id)

    def get_latest_job(self, run_id: str) -> Job:
        return self.runs.get_latest_job(run_id)

    def get_job(self, job_id: str) -> Job:
        return self.runs.get_job(job_id)

    def get_run(self, run_id: str) -> Run:
        return self.runs.get(run_id)

    def get_run_view(self, run_id: str) -> RunView:
        return self.runs.get_view(run_id)

    def list_runs(
        self, filter: RunFilter | None = None, *, offset: int = 0, limit: int | None = None
    ) -> list[RunView]:
        return self.runs.list(filter, offset=offset, limit=limit)

    def read_run_count(self, filter: RunFilter | None = None) -> int:
        return self.runs.read_count(filter)

    def get_status(self, run_id: str) -> JobStatus:
        return self.get_latest_job(run_id).status

    def find_outcome(self, run_id: str) -> Outcome | None:
        return self.get_latest_job(run_id).outcome

    def get_run_of_job(self, job_id: str) -> Run:
        return self.runs.get(self.runs.get_job(job_id).run_id)

    def get_result(self, run_id: str) -> RunResult:
        # Results key to the run, so a further attempt must not hide them.
        run = self.get_run(run_id)
        if run.finished_at is None:
            raise RunNotFinishedError(run_id, self.get_status(run_id).value)
        if run.network is None:
            # It finished; there was simply no stored network for it to author.
            raise UnknownResultError(run_id)
        key = read_current_key(self.projects, run, run.network)
        try:
            version = run.output_version_id or self._find_authored_version(key, run_id)
            if version is None:
                raise UnknownResultError(run_id)
            authored = self.networks.get_version(key, version_id=version)
        except (NetworkNotFoundError, VersionNotFoundError) as gone:
            raise UnknownResultError(run_id) from gone
        return build_run_result(authored.network)

    def _find_authored_version(self, key: NetworkKey, run_id: str) -> VersionId | None:
        """A redelivered completion carries an outcome and no version, so the run names
        none while the version it wrote is still in the network's history.

        A backend that keeps no history stores no authoring run, so there the stored
        version answers while it holds a successful solve's results. A finished run
        succeeded, so those are this run's unless a later run's solve replaced them.
        """
        if self.networks.keeps_history:
            found = self.networks.list_versions(key, run_id=run_id)
        else:
            found = self.networks.list_versions(key, status=NetworkStatus.SUCCEEDED)
        return found[-1].version_id if found else None

    def build_attempt_completion(self, run_id: str) -> AttemptCompletion:
        """A thread-safe future resolved with the run's terminal outcome by the
        completion seam (``record_outcome``); pre-resolved if it already finished.

        Keyed by the attempt, because that is what a completion reports. The store read
        is inside the lock, which is what stops a completion landing between the read and
        the registration and resolving nothing.
        """
        with self._waiters_lock:
            attempt = self.get_latest_job(run_id)
            if attempt.outcome is None:
                waiter = self._waiters.setdefault(attempt.job_id, Future())
                return AttemptCompletion(attempt.job_id, waiter)
        return AttemptCompletion(attempt.job_id, _build_resolved_future(attempt.outcome))

    def discard_waiter(self, job_id: str) -> None:
        """Drop a waiter the poll fallback, not the completion event, woke."""
        with self._waiters_lock:
            self._waiters.pop(job_id, None)

    def _set_waiter_result(self, job_id: str) -> None:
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

    def record_outcome(
        self,
        job_id: str,
        outcome: Outcome,
        *,
        output_version_id: VersionId | None = None,
        measurements: RunMeasurements | None = None,
    ) -> RecordResult:
        """The inbound seam's completion entry point; reports the disposition
        (see RunStore.record_outcome). Idempotent on redelivery."""
        record_result = self.runs.record_outcome(
            job_id, outcome, output_version_id=output_version_id, measurements=measurements
        )
        self._set_waiter_result(job_id)
        return record_result


def _has_solve_checks_of_its_own(framework: Framework) -> bool:
    return type(framework).list_solve_problems is not Framework.list_solve_problems


def _build_resolved_future(outcome: Outcome) -> Future[Outcome]:
    future: Future[Outcome] = Future()
    future.set_result(outcome)
    return future
