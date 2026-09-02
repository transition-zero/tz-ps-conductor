"""The in-process worker reports through the same inbound seam as the remote path
(``mark_running`` / ``update_job_status``), so job completion has exactly one
definition. The remote path is a different ``Executor`` that publishes a 'solve' event
and receives a reply event via that seam; it never invokes this worker.
"""

from __future__ import annotations

import logging
from typing import Protocol

from tz_ps_datawarehouse import (
    NetworkNotFoundError,
    NetworkWarehouse,
    SolveOutput,
    VersionNotFoundError,
)
from tz_ps_models import (
    FailureReason,
    JobStatus,
    NetworkKey,
    NetworkModel,
    Outcome,
    RecordResult,
    Run,
    RunResult,
    VersionId,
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
from tz_ps_runner.fold import apply_results
from tz_ps_runner.handover import HandoverSpace
from tz_ps_runner.registry import SolverRegistry

logger = logging.getLogger(__name__)


def _cleared(model: NetworkModel | None, outcome: Outcome) -> NetworkModel | None:
    """A failed run authors this, or its failure has nowhere to land."""
    if model is None:
        return None
    return apply_results(model, RunResult(framework_name=model.framework_name), outcome)


def _no_network_outcome(task: SolveTask) -> Outcome:
    """Do not report a deleted network as ``STORAGE_ERROR``: nothing is wrong with the
    disk, and a re-publish would find nothing to publish."""
    return Outcome.failure(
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
        model = None
        try:
            model = self._model_for(task)
            if model is None:
                return SolveAttempt(_no_network_outcome(task), None)
            try:
                return self._solved(task, model)
            except SolveFailure as failure:
                # A SolveFailure a non-conforming solver malformed is refused by Outcome,
                # and the guard below turns that refusal into a solver error.
                failed = Outcome.failure(failure.reason, failure.detail)
                return SolveAttempt(failed, _cleared(model, failed))
        except TransientSolveError:
            raise
        except Exception as exc:
            logger.exception("solver failed for job %r", task.job_id)
            failed = Outcome.failure(FailureReason.SOLVER_ERROR, f"{type(exc).__name__}: {exc}")
            return SolveAttempt(failed, _cleared(model, failed))

    def _solved(self, task: SolveTask, model: NetworkModel) -> SolveAttempt:
        solver = self._get_solver(model.framework_name)
        self._lifecycle.mark_running(task.job_id)
        destination = self._handover.destination_for(task.job_id, task.attempt)
        results = solver.solve(SolveRequest(model, task.params, destination))
        success = Outcome.success()
        return SolveAttempt(success, apply_results(model, results, success), results.series)

    def publish(self, job_id: str, attempt: SolveAttempt) -> Published:
        try:
            run = self._lifecycle.run_for(job_id)
        except Exception as exc:
            # Escaping here would strand the job in RUNNING: the workflow never reaches
            # its record step, and a re-publish only reads a recorded STORAGE_ERROR.
            logger.exception("could not read the run of job %r", job_id)
            return Published(
                Outcome.failure(FailureReason.STORAGE_ERROR, f"{type(exc).__name__}: {exc}"),
                None,
            )
        if run.network is None or run.network.version_id is None or attempt.solved is None:
            return Published(attempt.outcome, None)
        solved = attempt.solved
        # The run says which stored network it answers for, and that is authoritative:
        # the model handed to a solve carries whatever names its caller held it under.
        solved.project_name = run.network.project
        solved.name = run.network.name
        try:
            info = self._networks.add_run_version(
                SolveOutput(
                    network=solved,
                    title=f"results of run {run.run_id}",
                    run_id=run.run_id,
                    attempt_id=job_id,
                    parent_version_id=run.network.version_id,
                    series=attempt.series,
                )
            )
        except (NetworkNotFoundError, VersionNotFoundError):
            logger.warning(
                "job %r solved a network that is no longer stored; no version written", job_id
            )
            return Published(attempt.outcome, None)
        except Exception as exc:
            logger.exception("could not write a version for job %r", job_id)
            if not attempt.outcome.is_success:
                # The solve already failed; the failed write is not what to report.
                return Published(attempt.outcome, None)
            return Published(
                Outcome.failure(FailureReason.STORAGE_ERROR, f"{type(exc).__name__}: {exc}"),
                None,
            )
        return Published(attempt.outcome, info.version_id)

    def record(self, job_id: str, published: Published) -> None:
        """Do not delete the handover unconditionally. One the warehouse never took is
        what lets a fixed bug publish this work instead of solving it again."""
        try:
            self._lifecycle.update_job_status(
                job_id, published.outcome, output_version_id=published.output_version_id
            )
        except Exception:
            logger.exception("could not record the outcome for job %r", job_id)
        if not published.is_storage_failure:
            self._handover.discard(job_id)

    def _model_for(self, task: SolveTask) -> NetworkModel | None:
        try:
            return self._networks.get_version(
                NetworkKey(project=task.network.project, name=task.network.name),
                version_id=task.network.version_id,
            ).network
        except (NetworkNotFoundError, VersionNotFoundError):
            logger.warning("job %r reads a network that is no longer stored", task.job_id)
            return None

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


def _solver_error(exc: Exception) -> Outcome:
    return Outcome.failure(FailureReason.SOLVER_ERROR, f"{type(exc).__name__}: {exc}")
