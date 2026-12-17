"""The in-process worker reports through the same inbound seam as the remote path
(``mark_running`` / ``record_outcome``), so job completion has exactly one
definition. The remote path is a different ``Executor`` that publishes a 'solve' event
and receives a reply event via that seam; it never invokes this worker.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from typing import NamedTuple, Protocol

from pydantic import JsonValue, TypeAdapter
from tz_ps_datawarehouse import (
    InputsChange,
    NetworkNotFoundError,
    NetworkWarehouse,
    ProjectWarehouse,
    SolveResult,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.renames import find_current_key
from tz_ps_datawarehouse.solved_network import list_handover_dimension_names
from tz_ps_models import (
    HAS_RESULTS,
    FailureReason,
    HandoverInput,
    HandoverKeys,
    HandoverTarget,
    JobStatus,
    LogLine,
    MethodWrites,
    NetworkKey,
    NetworkRecord,
    NetworkRef,
    NetworkStatus,
    NewVersionTarget,
    ObjectKey,
    Outcome,
    RecordResult,
    Run,
    RunAttempt,
    RunInput,
    RunMeasurements,
    RunMethod,
    RunTarget,
    RunWarning,
    StoredVersionInput,
    VersionId,
    VersionInfo,
)
from tz_ps_models.framework import get_framework_or_fallback
from tz_ps_models.values import MetadataValue
from tz_ps_ports import (
    NetworkHandover,
    Published,
    SolveAttempt,
    SolveCancelledError,
    SolveError,
    Solver,
    SolveRequest,
    SolveStoppedError,
    SolveTask,
    TransientSolveError,
    build_log_context,
    set_log_context,
)

from tz_ps_runner.errors import RunTargetMismatchError, UnknownSolverError
from tz_ps_runner.fold import as_network_status
from tz_ps_runner.handover import HandoverSpace
from tz_ps_runner.registry import SolverRegistry
from tz_ps_runner.solves_in_this_process import add_solve_in_this_process

logger = logging.getLogger(__name__)

_LISTED_WARNINGS = TypeAdapter(tuple[RunWarning, ...])


def find_versioned_network(input: RunInput, target: RunTarget) -> NetworkRef | None:
    """The stored network that the run writes a new version of. None for a run that reads
    or writes a handover."""
    if isinstance(input, StoredVersionInput) and isinstance(target, NewVersionTarget):
        return input.network
    return None


class HandoverRun(NamedTuple):
    input: HandoverInput
    target: HandoverTarget


class _SolvedMetadata(NamedTuple):
    framework_name: str
    metadata: Mapping[str, MetadataValue]


def find_handover_run(input: RunInput, target: RunTarget) -> HandoverRun | None:
    """None for a run that reads or writes a stored version."""
    if isinstance(input, HandoverInput) and isinstance(target, HandoverTarget):
        return HandoverRun(input, target)
    return None


def validate_matching_target(input: RunInput, target: RunTarget) -> None:
    if find_versioned_network(input, target) is None and find_handover_run(input, target) is None:
        raise RunTargetMismatchError(input.kind, target.kind)


def _build_mismatch_outcome(input: RunInput, target: RunTarget) -> Outcome:
    return Outcome.build_failure(
        FailureReason.INVALID, str(RunTargetMismatchError(input.kind, target.kind))
    )


def _build_network_key(network: NetworkRef) -> NetworkKey:
    return NetworkKey(project=network.project, name=network.name)


def read_current_key(
    projects: ProjectWarehouse, networks: NetworkWarehouse, run: Run, network: NetworkRef
) -> NetworkKey:
    key = _build_network_key(network)
    found = find_current_key(
        projects.list_aliases(), networks.list_aliases(), key, as_of=run.created_at
    )
    return found or key


def find_run_method(run: Run, framework_name: str) -> RunMethod | None:
    return get_framework_or_fallback(framework_name).find_method(run.method)


def is_writing_inputs(method: RunMethod | None) -> bool:
    return method is not None and method.writes is MethodWrites.INPUTS


def _build_title(method: RunMethod | None, parent_number: int, fixed: Sequence[str]) -> str:
    label = f"{method.label} run" if method is not None else "Run"
    title = f"{label} of v{parent_number}"
    return f"{title}, {' and '.join(fixed)} fixed" if fixed else title


def _build_storage_failure(error: Exception) -> Outcome:
    return Outcome.build_failure(FailureReason.STORAGE_ERROR, f"{type(error).__name__}: {error}")


def _build_failed_publish(attempt: SolveAttempt, failure: Exception) -> Published:
    if not attempt.outcome.is_success:
        # The solve already failed; the failed write is not what to report.
        return Published(attempt.outcome, None)
    return Published(_build_storage_failure(failure), None)


def _build_failed_target_write(attempt: SolveAttempt, failure: Exception) -> Published:
    """A failed solve keeps its own reason, and the detail says the target is missing: a
    handover run has no output version whose absence would say so."""
    outcome = attempt.outcome
    if outcome.is_success or outcome.failure_reason is None:
        return _build_failed_publish(attempt, failure)
    detail = f"the target was not written: {type(failure).__name__}: {failure}"
    if outcome.detail:
        detail = f"{outcome.detail}; {detail}"
    return Published(Outcome.build_failure(outcome.failure_reason, detail), None)


class _StorageFailed(Exception):
    """Raised where storage fails before any solver runs, so the guard in ``solve``
    cannot mistake it for the solver's own failure."""

    def __init__(self, reason: Exception) -> None:
        super().__init__(reason)
        self.reason = reason


@contextmanager
def _report_a_storage_failure() -> Iterator[None]:
    """Every call wrapped in this reads or writes storage and runs before the solver, so
    anything but a missing network is that storage failing.

    Not ``OSError`` alone: a git subprocess, DuckDB and SQLAlchemy each raise a type of
    their own, and the guard in ``solve`` would report every one of them as the
    solver's failure.
    """
    try:
        yield
    except (NetworkNotFoundError, VersionNotFoundError):
        raise
    except Exception as failure:
        raise _StorageFailed(failure) from failure


@dataclass(frozen=True)
class _AuthoredVersion:
    """Which stored network a publish writes to, off which parent, for which attempt.

    ``network`` is the run's and never the solve's: the run says which stored network
    it answers for, and that is authoritative. ``key`` is where that network is now.
    """

    key: NetworkKey
    parent_version_id: VersionId
    author: RunAttempt
    method: RunMethod | None
    params: Mapping[str, JsonValue]
    parent_number: int
    description: str

    @classmethod
    def build_for_attempt(
        cls,
        job_id: str,
        run: Run,
        network: NetworkRef,
        key: NetworkKey,
        record: NetworkRecord,
    ) -> _AuthoredVersion:
        method = find_run_method(run, record.framework_name)
        return cls(
            key=key,
            parent_version_id=network.version_id or VersionId.LATEST,
            author=RunAttempt(run_id=run.run_id, attempt_id=job_id),
            method=method,
            params=run.solve_params,
            parent_number=record.version.version_number,
            description=f"Run {run.run_id}",
        )

    def build_title(self, fixed: Sequence[str] = ()) -> str:
        return _build_title(self.method, self.parent_number, fixed)


def _build_no_network_outcome(network: NetworkRef) -> Outcome:
    """Do not report a deleted network as ``STORAGE_ERROR``: nothing is wrong with the
    disk, and a re-publish would find nothing to publish."""
    return Outcome.build_failure(
        FailureReason.UNKNOWN,
        detail=(
            f"version {network.version_id} of network {network.name!r} "
            f"in project {network.project!r} is no longer stored"
        ),
    )


def _build_no_handover_outcome(missing: ObjectKey) -> Outcome:
    """Not ``SOLVER_ERROR``: the step that wrote the input is what failed."""
    return Outcome.build_failure(
        FailureReason.UNKNOWN, detail=f"the input handover {missing!r} is not stored"
    )


class JobLifecycle(Protocol):
    """The inbound seam the worker reports to: 'started' and 'finished'."""

    def get_run_of_job(self, job_id: str) -> Run: ...

    def get_job_status(self, job_id: str) -> JobStatus: ...

    def mark_running(self, job_id: str) -> JobStatus: ...

    def mark_publishing(self, job_id: str) -> JobStatus: ...

    def record_outcome(
        self,
        job_id: str,
        outcome: Outcome,
        *,
        output_version_id: VersionId | None = None,
        measurements: RunMeasurements | None = None,
    ) -> RecordResult: ...


class RunLogWriter(Protocol):
    """Where the worker keeps a solve's output; ``RunStore`` satisfies it."""

    def append_log(self, job_id: str, attempt: int, lines: Sequence[LogLine]) -> None: ...

    def restart_log(self, job_id: str, attempt: int) -> None: ...


class _JobCancellation:
    def __init__(self, lifecycle: JobLifecycle, job_id: str) -> None:
        self._lifecycle = lifecycle
        self._job_id = job_id

    def is_cancelled(self) -> bool:
        try:
            return self._lifecycle.get_job_status(self._job_id) is JobStatus.CANCELLED
        except Exception:
            logger.warning(
                "could not read whether job %r is cancelled", self._job_id, exc_info=True
            )
            return False


class _AttemptLog:
    """Swallows a failed write, because a solve must not fail for want of its log."""

    def __init__(self, writer: RunLogWriter, job_id: str, attempt: int) -> None:
        self._writer = writer
        self._job_id = job_id
        self._attempt = attempt
        self._lock = threading.Lock()

    def restart(self) -> None:
        with self._lock:
            self._keep_going(self._writer.restart_log, self._job_id, self._attempt)

    def write(self, lines: Sequence[LogLine]) -> None:
        with self._lock:
            self._keep_going(self._writer.append_log, self._job_id, self._attempt, lines)

    def _keep_going(self, call: Callable[..., None], *args: object) -> None:
        try:
            call(*args)
        except Exception:
            logger.warning(
                "could not store the log of job %r attempt %d",
                self._job_id,
                self._attempt,
                exc_info=True,
            )


class LocalSolveWorker:
    def __init__(
        self,
        solvers: SolverRegistry,
        networks: NetworkWarehouse,
        projects: ProjectWarehouse,
        lifecycle: JobLifecycle,
        handover: HandoverSpace,
        log: RunLogWriter,
    ) -> None:
        self._solvers = solvers
        self._networks = networks
        self._projects = projects
        self._lifecycle = lifecycle
        self._handover = handover
        self._log = log

    def solve(self, task: SolveTask) -> SolveAttempt:
        """Do not narrow the guards below to the failures a conforming solver raises. Only
        ``TransientSolveError`` may leave here; any other escape strands the job in
        RUNNING. Do not widen them to ``BaseException`` either: ``SolveStoppedError`` leaves
        the job in RUNNING on purpose, for the process that continues it.
        """
        with add_solve_in_this_process(task.job_id), set_log_context(job=task.job_id):
            try:
                run_id = self._lifecycle.get_run_of_job(task.job_id).run_id
            except Exception as failure:
                logger.exception("job %r could not reach its storage", task.job_id)
                return SolveAttempt(_build_storage_failure(failure))
            with set_log_context(run=run_id):
                return self._solve_as_run(task, run_id)

    def _solve_as_run(self, task: SolveTask, run_id: str) -> SolveAttempt:
        try:
            return self._solve_one_attempt(task, run_id)
        except TransientSolveError:
            raise
        except Exception as failure:
            logger.exception("solver failed for job %r", task.job_id)
            return SolveAttempt(
                Outcome.build_failure(
                    FailureReason.SOLVER_ERROR, f"{type(failure).__name__}: {failure}"
                )
            )

    def _solve_one_attempt(self, task: SolveTask, run_id: str) -> SolveAttempt:
        try:
            return self._solve_the_input(task, run_id)
        except _StorageFailed as failed:
            logger.exception("job %r could not reach its storage", task.job_id)
            return SolveAttempt(_build_storage_failure(failed.reason))
        except SolveError as failure:
            logger.info("job %r failed: %s: %s", task.job_id, failure.reason.value, failure.detail)
            # A SolveError a non-conforming solver malformed is refused by Outcome, and
            # the guard in _solve_as_run turns that refusal into a solver error.
            return SolveAttempt(Outcome.build_failure(failure.reason, failure.detail))
        except SolveCancelledError:
            logger.info("job %r stopped solving because its run was cancelled", task.job_id)
            return self._discard_the_cancelled_attempt(task.job_id)

    def _solve_the_input(self, task: SolveTask, run_id: str) -> SolveAttempt:
        network = find_versioned_network(task.input, task.target)
        if network is not None:
            return self._solve_the_stored_version(task, run_id, network)
        handovers = find_handover_run(task.input, task.target)
        if handovers is None:
            logger.warning("job %r writes a target its input does not match", task.job_id)
            return SolveAttempt(_build_mismatch_outcome(task.input, task.target))
        return self._solve_in_place(task, run_id, handovers.input)

    def _solve_the_stored_version(
        self, task: SolveTask, run_id: str, network: NetworkRef
    ) -> SolveAttempt:
        try:
            return self._solve_a_copy(task, run_id, network)
        except (NetworkNotFoundError, VersionNotFoundError):
            logger.warning("job %r reads a network that is no longer stored", task.job_id)
            return SolveAttempt(_build_no_network_outcome(network))

    def _solve_a_copy(self, task: SolveTask, run_id: str, network: NetworkRef) -> SolveAttempt:
        with _report_a_storage_failure():
            run = self._lifecycle.get_run_of_job(task.job_id)
            key = read_current_key(self._projects, self._networks, run, network)
        version_id = network.version_id or VersionId.LATEST
        record = self._read_the_record(key, version_id)
        solver = self._get_solver(record.framework_name)
        read_from = self._get_version_to_read(run, key, record, version_id)
        if self._mark_running(task, record.framework_name) is JobStatus.CANCELLED:
            return self._discard_the_cancelled_attempt(task.job_id)
        input_handover = self._write_the_input(task, key, read_from)
        request = self._build_solve_request(
            task, run, input_handover, holds_labels=bool(record.dimensions)
        )
        return self._solve_unless_cancelled(task.job_id, solver, request)

    def _solve_in_place(self, task: SolveTask, run_id: str, input: HandoverInput) -> SolveAttempt:
        missing = self._find_missing_input_key(input.keys)
        if missing is not None:
            logger.warning("job %r reads a handover that is not stored", task.job_id)
            return SolveAttempt(_build_no_handover_outcome(missing))
        solver = self._get_solver(input.framework)
        with _report_a_storage_failure():
            run = self._lifecycle.get_run_of_job(task.job_id)
        if self._mark_running(task, input.framework) is JobStatus.CANCELLED:
            return self._discard_the_cancelled_attempt(task.job_id)
        input_handover = self._handover.build_handover_from_record(input.keys)
        with _report_a_storage_failure():
            holds_labels = bool(list_handover_dimension_names(input_handover))
        request = self._build_solve_request(task, run, input_handover, holds_labels=holds_labels)
        return self._solve_unless_cancelled(task.job_id, solver, request)

    def _find_missing_input_key(self, keys: HandoverKeys) -> ObjectKey | None:
        with _report_a_storage_failure():
            return self._handover.find_missing_key(keys)

    def _mark_running(self, task: SolveTask, framework: str) -> JobStatus:
        with _report_a_storage_failure():
            status = self._lifecycle.mark_running(task.job_id)
        if status is not JobStatus.CANCELLED:
            logger.info("job %r attempt %d started on %r", task.job_id, task.attempt, framework)
        return status

    def _solve_unless_cancelled(
        self, job_id: str, solver: Solver, request: SolveRequest
    ) -> SolveAttempt:
        """A cancel can end a solve with any answer, such as a success the solver wrote
        before its next poll or a ``SolveError`` from a killed process, so the status
        decides, whatever the solver gave."""
        try:
            handover = solver.solve(request)
        except (Exception, SolveStoppedError):
            if request.cancellation.is_cancelled():
                return self._discard_the_cancelled_attempt(job_id)
            raise
        if request.cancellation.is_cancelled():
            return self._discard_the_cancelled_attempt(job_id)
        return SolveAttempt(Outcome.build_success(), handover.as_record())

    def _discard_the_cancelled_attempt(self, job_id: str) -> SolveAttempt:
        """A cancelled workflow never reaches ``record_outcome``, the other step that
        discards the handovers."""
        self._handover.discard_handovers(job_id)
        return SolveAttempt(Outcome.build_cancelled())

    def _read_the_record(self, key: NetworkKey, version_id: VersionId) -> NetworkRecord:
        with _report_a_storage_failure():
            return self._networks.get_record(key, version_id=version_id)

    def _get_version_to_read(
        self, run: Run, key: NetworkKey, record: NetworkRecord, version_id: VersionId
    ) -> VersionId:
        """The version the run solves, or for a method that needs results, the version
        holding the results it shows, whose input handover carries them: on a versioned
        backend that can be a child of the run's version. The submission checked every
        precondition, but on a backend that keeps no history the stored version can
        change before the solve, so ``has_results`` is checked again here; a kind the
        components answer is the framework solver's to check on its input."""
        method = get_framework_or_fallback(record.framework_name).find_method(run.method)
        needs_results = None if method is None else method.find_precondition(HAS_RESULTS.name)
        if needs_results is None:
            return version_id
        with _report_a_storage_failure():
            results = self._find_results_version(key, record.version, version_id)
        if results is None:
            raise SolveError(FailureReason.INVALID, detail=needs_results.unmet_detail)
        return results

    def _find_results_version(
        self, key: NetworkKey, version: VersionInfo, version_id: VersionId
    ) -> VersionId | None:
        """As ``Network.get_results`` finds them, from version metadata alone."""
        keeps_history = self._networks.keeps_history
        if version.status is NetworkStatus.SUCCEEDED and (
            version.authoring_run_id is not None or not keeps_history
        ):
            return version_id
        if not keeps_history:
            return None
        solved = self._networks.list_versions(
            key, status=NetworkStatus.SUCCEEDED, parent_version_id=version.version_id
        )
        return solved[-1].version_id if solved else None

    def _write_the_input(
        self, task: SolveTask, key: NetworkKey, version_id: VersionId
    ) -> NetworkHandover:
        input_handover = self._handover.build_input_handover(task.job_id, task.attempt)
        with _report_a_storage_failure():
            self._networks.write_handover(key, input_handover, version_id)
        return input_handover

    def _build_solve_request(
        self, task: SolveTask, run: Run, input_handover: NetworkHandover, *, holds_labels: bool
    ) -> SolveRequest:
        log = _AttemptLog(self._log, task.job_id, task.attempt)
        # A recovered step repeats its attempt, so the lines its first run wrote go.
        log.restart()
        return SolveRequest(
            solve_id=run.run_id,
            params=task.params,
            method=run.method,
            input_handover=input_handover,
            output_handover=self._handover.build_output_handover(
                task.job_id, task.attempt, holds_labels=holds_labels
            ),
            log=log,
            log_context=build_log_context(),
            cancellation=_JobCancellation(self._lifecycle, task.job_id),
        )

    def publish(self, job_id: str, attempt: SolveAttempt) -> Published:
        with set_log_context(job=job_id):
            try:
                run = self._lifecycle.get_run_of_job(job_id)
                status = self._lifecycle.mark_publishing(job_id)
            except Exception as failure:
                # Escaping here would strand the job in RUNNING: the workflow never
                # reaches its record step.
                logger.exception("could not read the run of job %r", job_id)
                return Published(_build_storage_failure(failure), None)
            with set_log_context(run=run.run_id):
                if status is JobStatus.CANCELLED:
                    return Published(Outcome.build_cancelled(), None)
                handovers = find_handover_run(run.input, run.target)
                if handovers is not None:
                    return self._write_the_target(job_id, run, handovers, attempt)
                network = find_versioned_network(run.input, run.target)
                if network is None or network.version_id is None:
                    logger.info(
                        "job %r wrote no version: its run does not solve a stored version "
                        "into a new version",
                        job_id,
                    )
                    return Published(attempt.outcome, None)
                return self._write_the_authored_version(job_id, run, network, attempt)

    def _write_the_target(
        self, job_id: str, run: Run, handovers: HandoverRun, attempt: SolveAttempt
    ) -> Published:
        try:
            self._write_the_solve_into_the_target(run, handovers, attempt)
        except Exception as failure:
            logger.exception("could not write the target of job %r", job_id)
            return _build_failed_target_write(attempt, failure)
        return Published(attempt.outcome, None)

    def _write_the_solve_into_the_target(
        self, run: Run, handovers: HandoverRun, attempt: SolveAttempt
    ) -> None:
        if attempt.handover is None:
            # As for a stored version: a failed attempt left no objects to author from.
            self._handover.write_network_without_results(
                handovers.input.keys, handovers.target.keys, as_network_status(attempt.outcome)
            )
            return
        method = find_run_method(run, handovers.input.framework)
        if is_writing_inputs(method):
            self._handover.write_changed_inputs(
                handovers.input.keys, attempt.handover, handovers.target.keys
            )
            return
        fixed = self._list_applied_fixes(method, run.solve_params, attempt.handover)
        self._handover.write_results_run_id(attempt.handover, run.run_id)
        self._handover.write_solved_network(
            handovers.input.keys,
            self._build_solved_keys_for_the_target(run, attempt.handover, handovers.target.keys),
            handovers.target.keys,
            takes_changed_inputs=bool(fixed),
        )

    @staticmethod
    def _build_solved_keys_for_the_target(
        run: Run, solved: HandoverKeys, target: HandoverKeys
    ) -> HandoverKeys:
        """``solved`` without its run values where they hold a set of rows for each label and
        ``target`` names only ``run_values``, the key an app released before dimensions
        reads and adds every row of. A run store keeps that key alone of a target's keys, so
        such a target holds no run values, and the measures job adds them to the version a
        later save stores."""
        if solved.run_values_by_label is None or target.run_values is None:
            return solved
        logger.warning(
            "run %r solved a network that holds a dimension into a handover, which keeps "
            "no measures of such a network; they are worked out when the result is saved",
            run.run_id,
        )
        return solved.model_copy(update={"run_values_by_label": None})

    def _list_applied_fixes(
        self, method: RunMethod | None, params: Mapping[str, JsonValue], solved: HandoverKeys
    ) -> list[str]:
        """Read off the solve's own record, never its ``solve_params``: a ticked fix may
        change nothing, and a failed solve writes no handover to record one in. The params
        only spare the read of a solve that ticked no fix."""
        if method is None or not method.is_fix_chosen(params):
            return []
        return method.list_applied_fixes(params, self._handover.read_metadata(solved))

    def _write_the_authored_version(
        self, job_id: str, run: Run, network: NetworkRef, attempt: SolveAttempt
    ) -> Published:
        try:
            info = self._update_under_the_current_name(job_id, run, network, attempt)
        except (NetworkNotFoundError, VersionNotFoundError):
            logger.warning(
                "job %r solved a network that is no longer stored; no version written", job_id
            )
            return Published(attempt.outcome, None)
        except Exception as failure:
            logger.exception("could not write a version for job %r", job_id)
            return _build_failed_publish(attempt, failure)
        return Published(attempt.outcome, info.version_id)

    def _update_under_the_current_name(
        self, job_id: str, run: Run, network: NetworkRef, attempt: SolveAttempt
    ) -> VersionInfo:
        """Retried once under a fresh lookup: a rename committing between the lookup and
        the save moves the network."""
        key = read_current_key(self._projects, self._networks, run, network)
        try:
            return self._update_the_network(
                self._build_authored(job_id, run, network, key), attempt
            )
        except NetworkNotFoundError:
            reread = self._lifecycle.get_run_of_job(job_id)
            moved = read_current_key(self._projects, self._networks, reread, network)
            if moved == key:
                raise
            return self._update_the_network(
                self._build_authored(job_id, reread, network, moved), attempt
            )

    def _build_authored(
        self, job_id: str, run: Run, network: NetworkRef, key: NetworkKey
    ) -> _AuthoredVersion:
        """The method is looked up on the framework of the version the run read, or of the
        stored version where only one is kept, since an edit may have replaced it."""
        version_id = network.version_id if self._networks.keeps_history else None
        record = self._networks.get_record(key, version_id=version_id)
        return _AuthoredVersion.build_for_attempt(job_id, run, network, key, record)

    def _update_the_network(self, asked: _AuthoredVersion, attempt: SolveAttempt) -> VersionInfo:
        if attempt.handover is None:
            # A solver writes the status succeeded and no other, so an attempt that
            # failed left no objects to author from. Its version is the parent with the
            # outputs dropped, reporting the outcome.
            return self._networks.update(
                asked.key,
                SolveResult(asked.author),
                asked.build_title(),
                status=as_network_status(attempt.outcome),
                description=asked.description,
                parent_version_id=asked.parent_version_id,
            )
        handover = self._handover.build_handover_from_record(attempt.handover)
        if is_writing_inputs(asked.method):
            return self._networks.update(
                asked.key,
                InputsChange(asked.author, handover),
                asked.build_title(),
                description=asked.description,
                parent_version_id=asked.parent_version_id,
            )
        fixed = self._list_applied_fixes(asked.method, asked.params, attempt.handover)
        self._handover.write_results_run_id(attempt.handover, asked.author.run_id)
        # No status: the solver wrote one into the handover's topology document, and the
        # warehouse copies it. The runner names a status only where there is no handover
        # to read one from.
        return self._networks.update(
            asked.key,
            SolveResult(asked.author, handover, takes_changed_inputs=bool(fixed)),
            asked.build_title(fixed),
            description=asked.description,
            parent_version_id=asked.parent_version_id,
        )

    def record_outcome(self, job_id: str, published: Published) -> None:
        with set_log_context(job=job_id, run=self._find_run_id(job_id)):
            measurements, warnings = self._find_what_job_measured(job_id, published)
            outcome = published.outcome.model_copy(update={"warnings": warnings})
            try:
                self._lifecycle.record_outcome(
                    job_id,
                    outcome,
                    output_version_id=published.output_version_id,
                    measurements=measurements,
                )
            except Exception:
                logger.exception("could not record the outcome for job %r", job_id)
            self._handover.discard_handovers(job_id)

    def _find_run_id(self, job_id: str) -> str | None:
        """``None`` when the run cannot be read: the outcome is recorded without it."""
        try:
            return self._lifecycle.get_run_of_job(job_id).run_id
        except Exception:
            return None

    def _find_what_job_measured(
        self, job_id: str, published: Published
    ) -> tuple[RunMeasurements | None, tuple[RunWarning, ...]]:
        """Read off a version's record or a target's topology, never a model, so no output
        number becomes a Python float. A failed read or conversion costs the measurements
        and the warnings, not the outcome, and a framework that raises, or lists a
        warning the store cannot write, costs its warnings alone."""
        if not published.outcome.is_success:
            return None, ()
        try:
            run = self._lifecycle.get_run_of_job(job_id)
            solved = self._find_solved_metadata(run, published.output_version_id)
            if solved is None:
                return None, ()
            measurements = RunMeasurements.build_from_metadata(solved.metadata)
        except Exception:
            logger.exception("could not read what job %r measured", job_id)
            return None, ()
        try:
            framework = get_framework_or_fallback(solved.framework_name)
            listed = _LISTED_WARNINGS.validate_python(framework.list_run_warnings(solved.metadata))
            # A text with a lone surrogate passes validation, and the store cannot write it.
            _LISTED_WARNINGS.dump_json(listed)
            return measurements, listed
        except Exception:
            logger.exception("could not list the warnings of job %r", job_id)
            return measurements, ()

    def _find_solved_metadata(
        self, run: Run, version_id: VersionId | None
    ) -> _SolvedMetadata | None:
        handovers = find_handover_run(run.input, run.target)
        if handovers is not None:
            metadata = self._handover.read_metadata(handovers.target.keys)
            return _SolvedMetadata(handovers.input.framework, metadata)
        network = find_versioned_network(run.input, run.target)
        if network is None or version_id is None:
            return None
        key = read_current_key(self._projects, self._networks, run, network)
        record = self._networks.get_record(key, version_id=version_id)
        return _SolvedMetadata(record.framework_name, record.metadata)

    def _get_solver(self, framework: str) -> Solver:
        # Translate every resolution failure into the one SolveError channel.
        try:
            solver = self._solvers.get_solver(framework)
        except UnknownSolverError as failure:
            raise SolveError(FailureReason.NO_SOLVER_FOUND, detail=str(failure)) from failure
        if not solver.is_provisioned():
            raise SolveError(
                FailureReason.SOLVER_NOT_PROVISIONED,
                detail=f"the {framework} solver runtime is not installed",
            )
        return solver
