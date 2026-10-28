"""The in-process worker reports through the same inbound seam as the remote path
(``mark_running`` / ``record_outcome``), so job completion has exactly one
definition. The remote path is a different ``Executor`` that publishes a 'solve' event
and receives a reply event via that seam; it never invokes this worker.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Protocol

from tz_ps_datawarehouse import (
    NetworkNotFoundError,
    NetworkWarehouse,
    ProjectWarehouse,
    SolveResult,
    VersionNotFoundError,
)
from tz_ps_models import (
    FailureReason,
    Job,
    JobStatus,
    LogLine,
    NetworkKey,
    NetworkRecord,
    NetworkRef,
    Outcome,
    RecordResult,
    Run,
    RunAttempt,
    RunMeasurements,
    VersionId,
    VersionInfo,
)
from tz_ps_ports import (
    ProvisioningGuide,
    Published,
    SolveAttempt,
    SolveError,
    Solver,
    SolveRequest,
    SolveTask,
    TransientSolveError,
)

from tz_ps_runner.errors import UnknownSolverError
from tz_ps_runner.fold import as_network_status
from tz_ps_runner.handover import HandoverSpace
from tz_ps_runner.registry import SolverRegistry

logger = logging.getLogger(__name__)


def _build_network_key(network: NetworkRef) -> NetworkKey:
    return NetworkKey(project=network.project, name=network.name)


def read_current_key(projects: ProjectWarehouse, run: Run, network: NetworkRef) -> NetworkKey:
    renamed = projects.find_renamed_project(network.project, as_of=run.created_at)
    return NetworkKey(project=renamed or network.project, name=network.name)


def _build_storage_failure(error: Exception) -> Outcome:
    return Outcome.build_failure(FailureReason.STORAGE_ERROR, f"{type(error).__name__}: {error}")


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
    title: str

    @classmethod
    def build_for_attempt(
        cls, job_id: str, run: Run, network: NetworkRef, key: NetworkKey
    ) -> _AuthoredVersion:
        return cls(
            key=key,
            parent_version_id=network.version_id or VersionId.LATEST,
            author=RunAttempt(run_id=run.run_id, attempt_id=job_id),
            title=f"results of run {run.run_id}",
        )


def _build_no_network_outcome(task: SolveTask) -> Outcome:
    """Do not report a deleted network as ``STORAGE_ERROR``: nothing is wrong with the
    disk, and a re-publish would find nothing to publish."""
    return Outcome.build_failure(
        FailureReason.UNKNOWN,
        detail=(
            f"version {task.network.version_id} of network {task.network.name!r} "
            f"in project {task.network.project!r} is no longer stored"
        ),
    )


class JobLifecycle(Protocol):
    """The inbound seam the worker reports to: 'started' and 'finished'."""

    def get_run_of_job(self, job_id: str) -> Run:
        """The solve this job is an attempt at, with the network and version it read."""
        ...

    def get_job(self, job_id: str) -> Job: ...

    def mark_running(self, job_id: str) -> JobStatus:
        """RUNNING, or the job's terminal status when it already finished."""
        ...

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
        # Kept from a solve's first attempt, or from a cancel that came first, until the job
        # records its outcome, so a cancel between two attempts reaches the second.
        self._cancels: dict[str, threading.Event] = {}
        self._cancels_lock = threading.Lock()

    def cancel(self, job_id: str) -> None:
        self._find_cancel_event(job_id).set()

    def _find_cancel_event(self, job_id: str) -> threading.Event:
        with self._cancels_lock:
            return self._cancels.setdefault(job_id, threading.Event())

    def _discard_cancel_event(self, job_id: str) -> None:
        with self._cancels_lock:
            self._cancels.pop(job_id, None)

    def solve(self, task: SolveTask) -> SolveAttempt:
        """Do not narrow the guard below to the failures a conforming solver raises. Only
        ``TransientSolveError`` may leave here; any other escape strands the job in
        RUNNING.
        """
        try:
            return self._solve_one_attempt(task)
        except TransientSolveError:
            raise
        except Exception as failure:
            logger.exception("solver failed for job %r", task.job_id)
            return SolveAttempt(
                Outcome.build_failure(
                    FailureReason.SOLVER_ERROR, f"{type(failure).__name__}: {failure}"
                )
            )

    def _solve_one_attempt(self, task: SolveTask) -> SolveAttempt:
        try:
            return self._solve_the_stored_version(task)
        except _StorageFailed as failed:
            logger.warning("job %r could not reach its storage", task.job_id)
            return SolveAttempt(_build_storage_failure(failed.reason))
        except (NetworkNotFoundError, VersionNotFoundError):
            logger.warning("job %r reads a network that is no longer stored", task.job_id)
            return SolveAttempt(_build_no_network_outcome(task))
        except SolveError as failure:
            # A SolveError a non-conforming solver malformed is refused by Outcome, and
            # the guard in solve turns that refusal into a solver error.
            return SolveAttempt(Outcome.build_failure(failure.reason, failure.detail))

    def _solve_the_stored_version(self, task: SolveTask) -> SolveAttempt:
        key = _build_network_key(task.network)
        version_id = task.network.version_id or VersionId.LATEST
        record = self._read_the_record(key, version_id)
        solver = self._get_solver(record.framework_name)
        with _report_a_storage_failure():
            if self._lifecycle.mark_running(task.job_id).is_terminal:
                # A cancel recorded the job before its solve started, so none starts.
                return SolveAttempt(self._read_recorded_outcome(task.job_id))
        request = self._build_solve_request(task, key, version_id)
        return SolveAttempt(Outcome.build_success(), solver.solve(request).as_record())

    def _read_the_record(self, key: NetworkKey, version_id: VersionId) -> NetworkRecord:
        with _report_a_storage_failure():
            return self._networks.get_record(key, version_id=version_id)

    def _build_solve_request(
        self, task: SolveTask, key: NetworkKey, version_id: VersionId
    ) -> SolveRequest:
        input_handover = self._handover.build_input_handover(task.job_id, task.attempt)
        with _report_a_storage_failure():
            self._networks.write_handover(key, input_handover, version_id)
            solve_id = self._lifecycle.get_run_of_job(task.job_id).run_id
        log = _AttemptLog(self._log, task.job_id, task.attempt)
        # A recovered step repeats its attempt, so the lines its first run wrote go.
        log.restart()
        return SolveRequest(
            solve_id=solve_id,
            params=task.params,
            input_handover=input_handover,
            output_handover=self._handover.build_output_handover(task.job_id, task.attempt),
            log=log,
            cancelled=self._find_cancel_event(task.job_id),
        )

    def _read_recorded_outcome(self, job_id: str) -> Outcome:
        outcome = self._lifecycle.get_job(job_id).outcome
        assert outcome is not None, f"job {job_id!r} is terminal with no outcome"
        return outcome

    def publish(self, job_id: str, attempt: SolveAttempt) -> Published:
        try:
            run = self._lifecycle.get_run_of_job(job_id)
            job = self._lifecycle.get_job(job_id)
        except Exception as failure:
            # Escaping here would strand the job in RUNNING: the workflow never
            # reaches its record step.
            logger.exception("could not read the run of job %r", job_id)
            return Published(_build_storage_failure(failure), None)
        if job.outcome is not None:
            # Another path, such as a cancel, recorded the outcome first, and the first
            # outcome wins: like a preflight refusal, it writes no version and leaves the
            # network's status alone.
            return Published(job.outcome, None)
        if run.network is None or run.network.version_id is None:
            return Published(attempt.outcome, None)
        return self._write_the_authored_version(job_id, run, run.network, attempt)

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
            if not attempt.outcome.is_success:
                # The solve already failed; the failed write is not what to report.
                return Published(attempt.outcome, None)
            return Published(_build_storage_failure(failure), None)
        return Published(attempt.outcome, info.version_id)

    def _update_under_the_current_name(
        self, job_id: str, run: Run, network: NetworkRef, attempt: SolveAttempt
    ) -> VersionInfo:
        """Retried once under a fresh lookup: a rename committing between the lookup and
        the save moves the network."""
        key = read_current_key(self._projects, run, network)
        try:
            return self._update_the_network(
                _AuthoredVersion.build_for_attempt(job_id, run, network, key), attempt
            )
        except NetworkNotFoundError:
            reread = self._lifecycle.get_run_of_job(job_id)
            moved = read_current_key(self._projects, reread, network)
            if moved == key:
                raise
            return self._update_the_network(
                _AuthoredVersion.build_for_attempt(job_id, reread, network, moved), attempt
            )

    def _update_the_network(self, asked: _AuthoredVersion, attempt: SolveAttempt) -> VersionInfo:
        if attempt.handover is None:
            # A solver writes the status succeeded and no other, so an attempt that
            # failed left no objects to author from. Its version is the parent with the
            # outputs dropped, reporting the outcome.
            return self._networks.update(
                asked.key,
                SolveResult(asked.author),
                asked.title,
                status=as_network_status(attempt.outcome),
                parent_version_id=asked.parent_version_id,
            )
        # No status: the solver wrote one into the handover's topology document, and the
        # warehouse copies it. The runner names a status only where there is no handover
        # to read one from.
        return self._networks.update(
            asked.key,
            SolveResult(asked.author, self._handover.build_handover_from_record(attempt.handover)),
            asked.title,
            parent_version_id=asked.parent_version_id,
        )

    def record_outcome(self, job_id: str, published: Published) -> None:
        try:
            self._lifecycle.record_outcome(
                job_id,
                published.outcome,
                output_version_id=published.output_version_id,
                measurements=self._find_measurements(job_id, published),
            )
        except Exception:
            logger.exception("could not record the outcome for job %r", job_id)
        self._discard_cancel_event(job_id)
        self._handover.discard_handovers(job_id)

    def _find_measurements(self, job_id: str, published: Published) -> RunMeasurements | None:
        """Read off the version's record, never its model, so no output number becomes a
        Python float. A failed read or conversion costs the measurements, not the outcome."""
        version_id = published.output_version_id
        if not published.outcome.is_success or version_id is None:
            return None
        try:
            run = self._lifecycle.get_run_of_job(job_id)
            if run.network is None:
                return None
            key = read_current_key(self._projects, run, run.network)
            record = self._networks.get_record(key, version_id=version_id)
            return RunMeasurements.build_from_metadata(record.metadata)
        except Exception:
            logger.exception("could not read what job %r measured", job_id)
            return None

    def _get_solver(self, framework: str) -> Solver:
        # Translate every resolution failure into the one SolveError channel.
        try:
            solver = self._solvers.get_solver(framework)
        except UnknownSolverError as failure:
            raise SolveError(FailureReason.NO_SOLVER_FOUND, detail=str(failure)) from failure
        if not solver.is_provisioned():
            raise SolveError(
                FailureReason.SOLVER_NOT_PROVISIONED,
                detail=_build_not_provisioned(framework, solver),
            )
        return solver


def _build_not_provisioned(framework: str, solver: Solver) -> str:
    detail = f"the {framework} solver runtime is not installed"
    remedy = solver.find_provisioning_remedy() if isinstance(solver, ProvisioningGuide) else None
    return detail if remedy is None else f"{detail}; {remedy}"
