"""The in-process worker reports through the same inbound seam as the remote path
(``mark_running`` / ``update_job_status``), so job completion has exactly one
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
    VersionNotFoundError,
)
from tz_ps_models import (
    FailureReason,
    JobStatus,
    NetworkKey,
    NetworkRef,
    NetworkSummary,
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
    SolveFailure,
    Solver,
    SolveRequest,
    SolveTask,
    TransientSolveError,
)

from tz_ps_runner.errors import UnknownSolverError
from tz_ps_runner.fold import status_of
from tz_ps_runner.handover import HandoverSpace
from tz_ps_runner.registry import SolverRegistry

logger = logging.getLogger(__name__)


def _key_of(network: NetworkRef) -> NetworkKey:
    return NetworkKey(project=network.project, name=network.name)


def _storage_failure(exc: Exception) -> Outcome:
    return Outcome.build_failure(FailureReason.STORAGE_ERROR, f"{type(exc).__name__}: {exc}")


class _StorageFailed(Exception):
    """Raised where storage fails before any solver runs, so the guard in ``compute``
    cannot mistake it for the solver's own failure."""

    def __init__(self, reason: Exception) -> None:
        super().__init__(reason)
        self.reason = reason


@contextmanager
def _as_a_storage_failure() -> Iterator[None]:
    """Every call wrapped in this reads or writes storage and runs before the solver, so
    anything but a missing network is that storage failing.

    Not ``OSError`` alone: a git subprocess, DuckDB and SQLAlchemy each raise a type of
    their own, and the guard in ``compute`` would report every one of them as the
    solver's failure.
    """
    try:
        yield
    except (NetworkNotFoundError, VersionNotFoundError):
        raise
    except Exception as exc:
        raise _StorageFailed(exc) from exc


@dataclass(frozen=True)
class _AuthoredVersion:
    """Which stored network a publish writes to, off which parent, for which attempt.

    ``network`` is the run's and never the solve's: the run says which stored network
    it answers for, and that is authoritative.
    """

    key: NetworkKey
    parent_version_id: VersionId
    author: RunAttempt
    title: str

    @classmethod
    def of(cls, job_id: str, run: Run, network: NetworkRef) -> _AuthoredVersion:
        return cls(
            key=_key_of(network),
            parent_version_id=network.version_id or VersionId.LATEST,
            author=RunAttempt(run_id=run.run_id, attempt_id=job_id),
            title=f"results of run {run.run_id}",
        )


def _no_network_outcome(task: SolveTask) -> Outcome:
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

    def run_for(self, job_id: str) -> Run:
        """The solve this job is an attempt at, with the network and version it read."""
        ...

    def mark_running(self, job_id: str) -> JobStatus: ...

    def update_job_status(
        self, job_id: str, outcome: Outcome, *, output_version_id: VersionId | None = None
    ) -> RecordResult: ...


class LocalSolveWorker:
    def __init__(
        self,
        solvers: SolverRegistry,
        networks: NetworkWarehouse,
        lifecycle: JobLifecycle,
        handover: HandoverSpace,
    ) -> None:
        self._solvers = solvers
        self._networks = networks
        self._lifecycle = lifecycle
        self._handover = handover

    def compute(self, task: SolveTask) -> SolveAttempt:
        """Do not narrow the guard below to the failures a conforming solver raises. Only
        ``TransientSolveError`` may leave here; any other escape strands the job in
        RUNNING.
        """
        try:
            return self._attempted(task)
        except TransientSolveError:
            raise
        except Exception as exc:
            logger.exception("solver failed for job %r", task.job_id)
            return SolveAttempt(
                Outcome.build_failure(FailureReason.SOLVER_ERROR, f"{type(exc).__name__}: {exc}")
            )

    def _attempted(self, task: SolveTask) -> SolveAttempt:
        try:
            return self._solved(task)
        except _StorageFailed as failed:
            logger.warning("job %r could not reach its storage", task.job_id)
            return SolveAttempt(_storage_failure(failed.reason))
        except (NetworkNotFoundError, VersionNotFoundError):
            logger.warning("job %r reads a network that is no longer stored", task.job_id)
            return SolveAttempt(_no_network_outcome(task))
        except SolveFailure as failure:
            # A SolveFailure a non-conforming solver malformed is refused by Outcome, and
            # the guard in compute turns that refusal into a solver error.
            return SolveAttempt(Outcome.build_failure(failure.reason, failure.detail))

    def _solved(self, task: SolveTask) -> SolveAttempt:
        key = _key_of(task.network)
        version_id = task.network.version_id or VersionId.LATEST
        summary = self._read_the_summary(key, version_id)
        solver = self._get_solver(summary.framework_name)
        with _as_a_storage_failure():
            self._lifecycle.mark_running(task.job_id)
        request = self._request_for(task, key, version_id)
        return SolveAttempt(Outcome.build_success(), solver.solve(request).as_record())

    def _read_the_summary(self, key: NetworkKey, version_id: VersionId) -> NetworkSummary:
        with _as_a_storage_failure():
            return self._networks.get_summary(key, version_id=version_id)

    def _request_for(self, task: SolveTask, key: NetworkKey, version_id: VersionId) -> SolveRequest:
        input_handover = self._handover.input_handover_for(task.job_id, task.attempt)
        with _as_a_storage_failure():
            self._networks.write_handover(key, input_handover, version_id)
            solve_id = self._lifecycle.run_for(task.job_id).run_id
        return SolveRequest(
            solve_id=solve_id,
            params=task.params,
            input_handover=input_handover,
            output_handover=self._handover.output_handover_for(task.job_id, task.attempt),
        )

    def publish(self, job_id: str, attempt: SolveAttempt) -> Published:
        try:
            run = self._lifecycle.run_for(job_id)
        except Exception as exc:
            # Escaping here would strand the job in RUNNING: the workflow never
            # reaches its record step.
            logger.exception("could not read the run of job %r", job_id)
            return Published(_storage_failure(exc), None)
        if run.network is None or run.network.version_id is None:
            return Published(attempt.outcome, None)
        return self._published(_AuthoredVersion.of(job_id, run, run.network), attempt)

    def _published(self, asked: _AuthoredVersion, attempt: SolveAttempt) -> Published:
        try:
            info = self._authored(asked, attempt)
        except (NetworkNotFoundError, VersionNotFoundError):
            logger.warning(
                "job %r solved a network that is no longer stored; no version written",
                asked.author.attempt_id,
            )
            return Published(attempt.outcome, None)
        except Exception as exc:
            logger.exception("could not write a version for job %r", asked.author.attempt_id)
            if not attempt.outcome.is_success:
                # The solve already failed; the failed write is not what to report.
                return Published(attempt.outcome, None)
            return Published(_storage_failure(exc), None)
        return Published(attempt.outcome, info.version_id)

    def _authored(self, asked: _AuthoredVersion, attempt: SolveAttempt) -> VersionInfo:
        if attempt.handover is None:
            # A solver writes the status succeeded and no other, so an attempt that
            # failed left no objects to author from. Its version is the parent with the
            # outputs dropped, reporting the outcome.
            return self._networks.update(
                asked.key,
                None,
                asked.title,
                status=status_of(attempt.outcome),
                parent_version_id=asked.parent_version_id,
                authored_by=asked.author,
            )
        # No status: the solver wrote one into the handover's topology document, and the
        # warehouse copies it. The runner names a status only where there is no handover
        # to read one from.
        return self._networks.update(
            asked.key,
            self._handover.live_handover_for(attempt.handover),
            asked.title,
            parent_version_id=asked.parent_version_id,
            authored_by=asked.author,
        )

    def record(self, job_id: str, published: Published) -> None:
        try:
            self._lifecycle.update_job_status(
                job_id, published.outcome, output_version_id=published.output_version_id
            )
        except Exception:
            logger.exception("could not record the outcome for job %r", job_id)
        self._handover.discard(job_id)

    def _get_solver(self, framework: str) -> Solver:
        # Translate every resolution failure into the one SolveFailure channel.
        try:
            solver = self._solvers.get(framework)
        except UnknownSolverError as exc:
            raise SolveFailure(FailureReason.NO_SOLVER_FOUND, detail=str(exc)) from exc
        if not solver.is_provisioned():
            raise SolveFailure(
                FailureReason.SOLVER_NOT_PROVISIONED,
                detail=f"the {framework} solver runtime is not installed",
            )
        return solver
