"""The in-process worker reports through the same inbound seam as the remote path
(``mark_running`` / ``record_outcome``), so job completion has exactly one
definition. The remote path is a different ``Executor`` that publishes a 'solve' event
and receives a reply event via that seam; it never invokes this worker.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator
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
    JobStatus,
    NetworkKey,
    NetworkRecord,
    NetworkRef,
    Outcome,
    RecordResult,
    Run,
    RunAttempt,
    VersionId,
    VersionInfo,
)
from tz_ps_ports import (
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


def read_current_key(
    projects: ProjectWarehouse, networks: NetworkWarehouse, run: Run, network: NetworkRef
) -> NetworkKey:
    """A rename stamps its alias before the old name stops being readable, so a run
    submitted in between walks past it. When the recorded key is gone, a rename at or
    before the run is taken only if it leads to the one key holding the run's version: a
    project that reused the name holds other version ids."""
    renamed = projects.find_renamed_project(network.project, as_of=run.created_at)
    if renamed is not None:
        return NetworkKey(project=renamed, name=network.name)
    recorded = _build_network_key(network)
    if networks.exists(recorded):
        return recorded
    return _find_the_key_holding_the_run(projects, networks, run, network) or recorded


def _find_the_key_holding_the_run(
    projects: ProjectWarehouse, networks: NetworkWarehouse, run: Run, network: NetworkRef
) -> NetworkKey | None:
    version_id = run.output_version_id or network.version_id
    if version_id is None:
        return None
    candidates = {
        NetworkKey(project=project, name=network.name)
        for project in projects.list_renamed_projects(network.project, as_of=run.created_at)
    }
    holding = [key for key in candidates if _holds_version(networks, key, version_id)]
    return holding[0] if len(holding) == 1 else None


def _holds_version(networks: NetworkWarehouse, key: NetworkKey, version_id: VersionId) -> bool:
    try:
        networks.get_record(key, version_id=version_id)
    except (NetworkNotFoundError, VersionNotFoundError):
        return False
    return True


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

    def mark_running(self, job_id: str) -> JobStatus: ...

    def record_outcome(
        self, job_id: str, outcome: Outcome, *, output_version_id: VersionId | None = None
    ) -> RecordResult: ...


class LocalSolveWorker:
    def __init__(
        self,
        solvers: SolverRegistry,
        networks: NetworkWarehouse,
        projects: ProjectWarehouse,
        lifecycle: JobLifecycle,
        handover: HandoverSpace,
    ) -> None:
        self._solvers = solvers
        self._networks = networks
        self._projects = projects
        self._lifecycle = lifecycle
        self._handover = handover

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
            self._lifecycle.mark_running(task.job_id)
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
        return SolveRequest(
            solve_id=solve_id,
            params=task.params,
            input_handover=input_handover,
            output_handover=self._handover.build_output_handover(task.job_id, task.attempt),
        )

    def publish(self, job_id: str, attempt: SolveAttempt) -> Published:
        try:
            run = self._lifecycle.get_run_of_job(job_id)
        except Exception as failure:
            # Escaping here would strand the job in RUNNING: the workflow never
            # reaches its record step.
            logger.exception("could not read the run of job %r", job_id)
            return Published(_build_storage_failure(failure), None)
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
        key = read_current_key(self._projects, self._networks, run, network)
        try:
            return self._update_the_network(
                _AuthoredVersion.build_for_attempt(job_id, run, network, key), attempt
            )
        except NetworkNotFoundError:
            reread = self._lifecycle.get_run_of_job(job_id)
            moved = read_current_key(self._projects, self._networks, reread, network)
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
                job_id, published.outcome, output_version_id=published.output_version_id
            )
        except Exception:
            logger.exception("could not record the outcome for job %r", job_id)
        self._handover.discard_handovers(job_id)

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
