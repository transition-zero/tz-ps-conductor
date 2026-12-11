"""The Runner — the composition root of the solve seam."""

from __future__ import annotations

import logging
import threading
from collections.abc import Iterable, Sequence
from concurrent.futures import Future
from datetime import datetime
from typing import NamedTuple

from tz_ps_datawarehouse import (
    NetworkNotFoundError,
    NetworkWarehouse,
    ProjectNotFoundError,
    ProjectWarehouse,
    RunFilter,
    RunNameSpan,
    RunRequest,
    RunStore,
    UnknownResultError,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.renames import (
    RenameTimeline,
    build_rename_timeline,
    find_current_key,
    list_name_spans,
)
from tz_ps_models import (
    RESULTS_RUN_ID,
    FailureReason,
    Framework,
    Job,
    JobStatus,
    NetworkAlias,
    NetworkKey,
    NetworkRecord,
    NetworkRef,
    NetworkStatus,
    NetworkSummary,
    Outcome,
    ProjectAlias,
    RecordResult,
    Run,
    RunMeasurements,
    RunMethod,
    RunResult,
    RunValuesQuery,
    RunValueTable,
    RunView,
    SolveOptions,
    StoredVersionInput,
    VersionId,
)
from tz_ps_ports import Executor, SolveOptionsBuilder, SolverDependencies

from tz_ps_runner.errors import (
    ResultNotStoredError,
    RunCancelledError,
    RunFinishedError,
    RunHasNoResultsError,
    RunNotFinishedError,
    RunWritingResultsError,
    RunWroteNoResultsError,
    UnknownSolverError,
)
from tz_ps_runner.fold import build_run_result
from tz_ps_runner.handover import (
    HandoverSpace,
    validate_distinct_keys,
    validate_unreserved_keys,
)
from tz_ps_runner.registry import SolverRegistry
from tz_ps_runner.worker import (
    LocalSolveWorker,
    find_run_method,
    find_versioned_network,
    is_writing_inputs,
    read_current_key,
    validate_matching_target,
)

logger = logging.getLogger(__name__)


class _SubmittedRun(NamedTuple):
    """A run that named a stored network. ``key`` is the name that network has now, and
    ``submitted_under`` the one the run itself carries."""

    run_id: str
    key: NetworkKey
    submitted_under: NetworkKey
    submitted_at: datetime


class _NetworkHolding(NamedTuple):
    """What a warehouse read found at one key. ``spans`` are the windows of submission
    time in which each earlier name addressed what the key holds now."""

    created_at: datetime | None
    spans: tuple[RunNameSpan, ...]
    is_readable: bool

    def is_absent_for(self, submitted_under: NetworkKey, submitted_at: datetime) -> bool:
        if not self.is_readable:
            return False
        if self.created_at is None or submitted_at < self.created_at:
            return True
        return not any(_is_inside_span(span, submitted_under, submitted_at) for span in self.spans)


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
        self._handover = handover
        # Public because the durable runtime takes it as the workflow's SolveSteps.
        # We pass it self so it reports outcomes by calling back into mark_running /
        # update_job_status, the same inbound seam a remote executor's reply hits.
        self.worker = LocalSolveWorker(
            self.solvers, self.networks, self.projects, self, handover, run_store
        )
        self.executor = executor

    def solve(self, request: RunRequest, *, idempotency_key: str | None = None) -> str:
        """Record the solve, hand a job for it to the executor, and return the run's id.

        A run is what a caller addresses: status/outcome/result on this runner all take
        one, and the job attempting it stays inside.

        ``idempotency_key`` makes a retried submission return the first run instead of
        solving again; it raises IdempotencyConflictError if the key was used for
        another request. A key whose run already failed answers with that failed run
        and starts no further attempt: submit again with no key for a fresh run.

        Raises RunTargetMismatchError, HandoverKeyReservedError and HandoverKeySharedError
        before it records a run."""
        _validate_run_request(request)
        submission = self.runs.submit(request, idempotency_key=idempotency_key)
        if submission.is_new or self._is_awaiting_dispatch(submission.job_id):
            self._dispatch(submission.job_id, request)
        return submission.run_id

    def build_solve_options(self, framework_name: str) -> SolveOptions:
        """The options of the framework's default method, as its solver on this machine
        can honour them. Raises UnknownFrameworkError for a framework nothing
        registers."""
        framework = Framework.get(framework_name)
        return self.build_method_options(framework_name, framework.default_method)

    def build_method_options(self, framework_name: str, method: str) -> SolveOptions:
        """The options ``method`` declares, as the framework's solver on this machine can
        honour them. Raises UnknownFrameworkError for a framework nothing registers, and
        UnknownMethodError for a method it does not declare."""
        declared = Framework.get(framework_name).get_method(method).options
        return self._build_narrowed_options(framework_name, declared)

    def list_methods(self, framework_name: str) -> list[RunMethod]:
        """The methods the framework declares, each with its options as
        ``build_method_options`` gives them. Raises UnknownFrameworkError for a framework
        nothing registers."""
        return [
            method.model_copy(
                update={"options": self._build_narrowed_options(framework_name, method.options)}
            )
            for method in Framework.get(framework_name).methods
        ]

    def _build_narrowed_options(self, framework_name: str, declared: SolveOptions) -> SolveOptions:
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

    def _dispatch(self, job_id: str, request: RunRequest) -> None:
        try:
            self.executor.submit_solve(job_id, request.input, request.target, request.solve_params)
        except Exception as failure:
            # The executor couldn't even accept the work; record it and move on.
            logger.exception("executor failed to accept job %r", job_id)
            self.record_outcome(
                job_id,
                Outcome.build_failure(
                    FailureReason.DISPATCH_ERROR, detail=f"{type(failure).__name__}: {failure}"
                ),
            )

    def get_latest_job(self, run_id: str) -> Job:
        return self.runs.get_latest_job(run_id)

    def get_run(self, run_id: str) -> Run:
        return self.runs.get(run_id)

    def get_run_view(self, run_id: str) -> RunView:
        return self.runs.get_view(run_id)

    def list_runs(
        self, filter: RunFilter | None = None, *, offset: int = 0, limit: int | None = None
    ) -> list[RunView]:
        """A filter naming a project, and a network beside it, also keeps the runs
        submitted under each earlier name a rename moved to it, and leaves out each run
        submitted before that network was created, or under its name before a rename moved
        it there, which belongs to a deleted network that had the name. ``created_at``
        bounds it only as finely as the warehouse keeps it: git keeps whole seconds."""
        return self.runs.list(self._build_filter_across_renames(filter), offset=offset, limit=limit)

    def read_run_count(self, filter: RunFilter | None = None) -> int:
        return self.runs.read_count(self._build_filter_across_renames(filter))

    def _build_filter_across_renames(self, filter: RunFilter | None) -> RunFilter | None:
        if filter is None or filter.project is None or filter.spans is not None:
            return filter
        spans = list_name_spans(
            self.projects.list_aliases(),
            self.networks.list_aliases(),
            filter.project,
            filter.network,
        )
        if filter.network is not None:
            spans = self._build_spans_since_creation(
                spans, NetworkKey(project=filter.project, name=filter.network)
            )
        return filter.model_copy(update={"project": None, "network": None, "spans": tuple(spans)})

    def _build_spans_since_creation(
        self, spans: list[RunNameSpan], key: NetworkKey
    ) -> list[RunNameSpan]:
        try:
            created_at = self.networks.get_record(key).created_at
        except NetworkNotFoundError:
            return spans
        return [
            span
            if span.created_from is not None and span.created_from >= created_at
            else span.model_copy(update={"created_from": created_at})
            for span in spans
        ]

    def read_unfinished_run_statuses(
        self, networks: Iterable[NetworkSummary]
    ) -> dict[NetworkKey, JobStatus]:
        """Each of ``networks`` whose latest run, the one ``list_runs`` with ``limit=1``
        answers for it, has not ended. A run submitted before the network was created, or
        under its name before a rename moved it there, belongs to a deleted network that had
        the name, so it is left out."""
        unfinished = self.runs.list(RunFilter(is_in_flight=True))
        if not unfinished:
            return {}
        project_aliases = self.projects.list_aliases()
        network_aliases = self.networks.list_aliases()
        created_at = {network.key: network.created_at for network in networks}
        found: set[NetworkKey] = set()
        for view in unfinished:
            if isinstance(view.run.input, StoredVersionInput):
                network = view.run.input.network
                key = NetworkKey(project=network.project, name=network.name)
                moved = find_current_key(
                    project_aliases, network_aliases, key, as_of=view.run.created_at
                )
                found.add(moved or key)
        statuses: dict[NetworkKey, JobStatus] = {}
        for key in found & created_at.keys():
            spans = list_name_spans(project_aliases, network_aliases, key.project, key.name)
            latest = next(iter(self.runs.list(RunFilter(spans=tuple(spans)), limit=1)), None)
            if latest is None or latest.run.created_at < created_at[key]:
                continue
            if not latest.latest_attempt.status.is_terminal:
                statuses[key] = latest.latest_attempt.status
        return statuses

    def read_run_ids_with_an_absent_network(self, views: Sequence[RunView]) -> set[str]:
        """Which of ``views`` name a stored network the warehouse no longer holds, so the
        run can no longer be opened. A run that read a handover names no stored network, so
        it is never one of these."""
        named = _list_runs_naming_a_network(views)
        aliases = self._find_renames() if named else None
        if aliases is None:
            return set()
        absent = self._list_absent_run_ids(aliases, named)
        return self._list_still_absent_run_ids(named, absent) if absent else absent

    def _find_renames(self) -> tuple[Sequence[ProjectAlias], Sequence[NetworkAlias]] | None:
        """Every rename, read once for the whole page: a rename landing between two reads
        would move one run's key and not another's. None when the read failed, so a fault
        leaves every run as it was."""
        try:
            return (self.projects.list_aliases(), self.networks.list_aliases())
        except Exception:
            logger.warning("could not read the renames, so no run reads as absent", exc_info=True)
            return None

    def _list_absent_run_ids(
        self,
        aliases: tuple[Sequence[ProjectAlias], Sequence[NetworkAlias]],
        named: Sequence[tuple[Run, NetworkRef]],
    ) -> set[str]:
        timeline = build_rename_timeline(*aliases)
        submitted = [_build_submitted_run(timeline, run, network) for run, network in named]
        held = {
            key: self._read_network_holding(aliases, key) for key in {run.key for run in submitted}
        }
        return {
            run.run_id
            for run in submitted
            if held[run.key].is_absent_for(run.submitted_under, run.submitted_at)
        }

    def _list_still_absent_run_ids(
        self, named: Sequence[tuple[Run, NetworkRef]], absent: set[str]
    ) -> set[str]:
        """Those of ``absent`` a second read of the renames also reads as absent. A rename
        that commits after the first read leaves the run's key with no record, which reads
        the same as a delete."""
        aliases = self._find_renames()
        if aliases is None:
            return absent
        return self._list_absent_run_ids(aliases, [run for run in named if run[0].run_id in absent])

    def _read_network_holding(
        self, aliases: tuple[Sequence[ProjectAlias], Sequence[NetworkAlias]], key: NetworkKey
    ) -> _NetworkHolding:
        spans = tuple(list_name_spans(*aliases, key.project, key.name))
        try:
            record = self.networks.get_record(key)
        except (NetworkNotFoundError, ProjectNotFoundError):
            return _NetworkHolding(created_at=None, spans=spans, is_readable=True)
        except Exception:
            # A fault proves nothing, so the run reads as it did before rather than
            # breaking the page that lists it or failing a cancel that already happened.
            logger.warning("could not read network %r, so its runs stay as they are", key)
            return _NetworkHolding(created_at=None, spans=spans, is_readable=False)
        return _NetworkHolding(created_at=record.created_at, spans=spans, is_readable=True)

    def get_status(self, run_id: str) -> JobStatus:
        return self.get_latest_job(run_id).status

    def get_job_status(self, job_id: str) -> JobStatus:
        return self.runs.get_job(job_id).status

    def cancel(self, run_id: str) -> None:
        """A run already cancelled is left as it is. Raises RunNotFoundError for an unknown
        run, RunFinishedError for one that succeeded or failed, and RunWritingResultsError
        for one that began to write its results. A solve that runs now stops when its solver
        next asks ``SolveRequest.cancellation``.
        """
        job_id = self.get_latest_job(run_id).job_id
        # Recorded first: the start-up sweep fails a job with no outcome whose workflow
        # is gone, so a stop between the two would leave the run failed, not cancelled.
        status = self.runs.mark_cancelled(job_id)
        # A live job refuses the cancel only once its version write began.
        if not status.is_terminal:
            raise RunWritingResultsError(run_id)
        if status is not JobStatus.CANCELLED:
            raise RunFinishedError(run_id, status.value)
        self._set_waiter_result(job_id)
        self._stop_the_work(job_id)

    def _stop_the_work(self, job_id: str) -> None:
        """The cancel is recorded and stands, so a failure here costs only the queue
        slot: the solver and the publish each read the record."""
        try:
            self.executor.cancel_solve(job_id)
        except Exception:
            logger.exception("the executor could not stop job %r", job_id)
        else:
            self._discard_the_handovers(job_id)

    def _discard_the_handovers(self, job_id: str) -> None:
        """The start-up sweep deletes what a failure here leaves."""
        try:
            self._handover.discard_handovers(job_id)
        except Exception:
            logger.exception("could not discard the handovers of cancelled job %r", job_id)

    def find_outcome(self, run_id: str) -> Outcome | None:
        return self.get_latest_job(run_id).outcome

    def get_run_of_job(self, job_id: str) -> Run:
        return self.runs.get(self.runs.get_job(job_id).run_id)

    def get_result(self, run_id: str) -> RunResult:
        key, version = self.get_authored_version(run_id)
        try:
            authored = self.networks.get_version(key, version_id=version)
        except (NetworkNotFoundError, VersionNotFoundError) as gone:
            raise UnknownResultError(run_id) from gone
        return build_run_result(
            authored.network,
            lambda query: self.networks.read_run_values(key, query, version_id=version),
        )

    def read_run_values(self, run_id: str, query: RunValuesQuery) -> RunValueTable:
        """The run values the run's version holds, as ``query`` keeps and groups them.

        Raises as ``get_result`` does, and RunValuesNotKeptError where the warehouse keeps
        none.
        """
        key, version = self.get_authored_version(run_id)
        try:
            return self.networks.read_run_values(key, query, version_id=version)
        except (NetworkNotFoundError, VersionNotFoundError) as gone:
            raise UnknownResultError(run_id) from gone

    def get_authored_version(self, run_id: str) -> tuple[NetworkKey, VersionId]:
        """The network, under its current name, and the version that holds the run's
        results: the version it wrote, or, where only one version is kept, the stored
        version while that still holds the run's values. Raises
        RunNotFoundError, ResultNotStoredError for a run that writes no version,
        RunHasNoResultsError for a run not finished or cancelled, or whose method writes
        inputs and no results, and UnknownResultError where its version is gone."""
        run = self.get_run(run_id)
        network = find_versioned_network(run.input, run.target)
        if network is None:
            raise ResultNotStoredError(run_id)
        # Results key to the run, so a further attempt must not hide them.
        if run.finished_at is None:
            raise self._build_no_results_error(run_id)
        key = read_current_key(self.projects, self.networks, run, network)
        record = self._get_record_of_run(run, key)
        if is_writing_inputs(find_run_method(run, record.framework_name)):
            raise RunWroteNoResultsError(run.run_id, run.method)
        try:
            version = self._find_results_version(key, run, record)
        except VersionNotFoundError:
            version = self._find_results_version_again(key, run)
        except NetworkNotFoundError as gone:
            raise UnknownResultError(run_id) from gone
        if version is None:
            raise UnknownResultError(run_id)
        return key, version

    def _find_results_version_again(self, key: NetworkKey, run: Run) -> VersionId | None:
        """Where only one version is kept, a save between the record's read and the read of
        its run values moves the record to a fresh version id."""
        try:
            return self._find_results_version(key, run, self._get_record_of_run(run, key))
        except (NetworkNotFoundError, VersionNotFoundError) as gone:
            raise UnknownResultError(run.run_id) from gone

    def _get_record_of_run(self, run: Run, key: NetworkKey) -> NetworkRecord:
        version_id = run.output_version_id if self.networks.keeps_history else None
        try:
            return self.networks.get_record(key, version_id=version_id)
        except (NetworkNotFoundError, VersionNotFoundError) as gone:
            raise UnknownResultError(run.run_id) from gone

    def _find_results_version(
        self, key: NetworkKey, run: Run, record: NetworkRecord
    ) -> VersionId | None:
        if self._holds_values_of_run(key, run, record):
            return record.version.version_id
        return run.output_version_id or self._find_authored_version(key, run.run_id)

    def _holds_values_of_run(self, key: NetworkKey, run: Run, record: NetworkRecord) -> bool:
        if self.networks.keeps_history or record.metadata.get(RESULTS_RUN_ID) != run.run_id:
            return False
        stored = record.version.version_id
        if stored == run.output_version_id:
            return True
        # A whole-network save keeps the results, and the run id with them, but not the
        # run values.
        return bool(self.networks.list_run_value_names(key, version_id=stored))

    def _build_no_results_error(self, run_id: str) -> RunHasNoResultsError:
        status = self.get_status(run_id)
        if status is JobStatus.CANCELLED:
            return RunCancelledError(run_id)
        return RunNotFinishedError(run_id, status.value)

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

    def mark_publishing(self, job_id: str) -> JobStatus:
        return self.runs.mark_publishing(job_id)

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


def _is_inside_span(span: RunNameSpan, key: NetworkKey, submitted_at: datetime) -> bool:
    if (span.project, span.network) != (key.project, key.name):
        return False
    if span.created_from is not None and submitted_at < span.created_from:
        return False
    return span.created_before is None or submitted_at < span.created_before


def _list_runs_naming_a_network(views: Sequence[RunView]) -> list[tuple[Run, NetworkRef]]:
    return [
        (view.run, view.run.input.network)
        for view in views
        if isinstance(view.run.input, StoredVersionInput)
    ]


def _build_submitted_run(timeline: RenameTimeline, run: Run, network: NetworkRef) -> _SubmittedRun:
    submitted_under = NetworkKey(project=network.project, name=network.name)
    current = timeline.find_current_key(submitted_under, as_of=run.created_at)
    return _SubmittedRun(
        run_id=run.run_id,
        key=current or submitted_under,
        submitted_under=submitted_under,
        submitted_at=run.created_at,
    )


def _validate_run_request(request: RunRequest) -> None:
    validate_matching_target(request.input, request.target)
    validate_unreserved_keys(request.input, request.target)
    validate_distinct_keys(request.input, request.target)


def _build_resolved_future(outcome: Outcome) -> Future[Outcome]:
    future: Future[Outcome] = Future()
    future.set_result(outcome)
    return future
