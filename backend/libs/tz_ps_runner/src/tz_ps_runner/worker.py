"""LocalSolveWorker — the in-process solve use-case, in three steps a caller
checkpoints separately: compute, publish, record.

They are three rather than one because a solve can take an hour and a publish can fail
on a full disk. Once the compute is checkpointed, a failed publish is retried against
the parquet the solve already wrote, and the expensive step never runs again.

It reports through the same inbound seam as the remote path (``mark_running`` /
``update_job_status``), so job completion has exactly one definition. The remote path
is a different ``Executor`` that publishes a 'solve' event and receives a reply event
via that seam; it never invokes this worker.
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
    JobId,
    JobStatus,
    NetworkKey,
    NetworkModel,
    Outcome,
    RecordResult,
    Run,
    RunId,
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
from tz_ps_runner.fold import apply_results, status_of
from tz_ps_runner.handover import HandoverSpace
from tz_ps_runner.registry import SolverRegistry

logger = logging.getLogger(__name__)


def _no_network_outcome(task: SolveTask) -> Outcome:
    """A network deleted between the submission and the solve. Not a storage failure:
    nothing is wrong with the disk, and there is nothing left to solve."""
    return Outcome.failure(
        FailureReason.UNKNOWN,
        detail=(
            f"version {task.network.version_id} of network {task.network.name!r} "
            f"in project {task.network.project!r} is no longer stored"
        ),
    )


class JobLifecycle(Protocol):
    """The inbound seam the worker reports to: 'started' and 'finished'."""

    def run_of(self, job_id: JobId) -> RunId:
        """Which solve this job is an attempt at; results key to that, not to the
        attempt."""
        ...

    def run_for(self, job_id: JobId) -> Run:
        """The solve this job is an attempt at, with the network and version it read.

        The worker needs both to write the results as a version of that network, and
        one read answers for them together.
        """
        ...

    def mark_running(self, job_id: JobId) -> JobStatus: ...

    def update_job_status(
        self, job_id: JobId, outcome: Outcome, *, output_version_id: VersionId | None = None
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
        """Solve, and translate the result — success or failure — into an Outcome.

        Raises ``TransientSolveError`` and nothing else: the caller owns that retry, and
        a recorded outcome would make the job terminal. Every other escape would strand
        the job in RUNNING, which is what this outer guard is for — a solver reporting a
        failure the vocabulary refuses reaches it rather than the caller.
        """
        try:
            return self._computed(task)
        except TransientSolveError:
            raise
        except Exception as exc:
            logger.exception("solver failed for job %r", task.job_id)
            return SolveAttempt(
                Outcome.failure(FailureReason.SOLVER_ERROR, f"{type(exc).__name__}: {exc}"), None
            )

    def _computed(self, task: SolveTask) -> SolveAttempt:
        model = self._model_for(task)
        if model is None:
            return SolveAttempt(_no_network_outcome(task), None)
        try:
            return self._solved(task, model)
        except SolveFailure as failure:
            return SolveAttempt(Outcome.failure(failure.reason, failure.detail), None)

    def _solved(self, task: SolveTask, model: NetworkModel) -> SolveAttempt:
        solver = self._get_solver(model.framework_name)
        self._lifecycle.mark_running(task.job_id)
        destination = self._handover.destination_for(task.job_id, task.attempt)
        results = solver.solve(SolveRequest(model, task.params, destination))
        return SolveAttempt(Outcome.success(), apply_results(model, results), results.series)

    def publish(self, job_id: JobId, attempt: SolveAttempt) -> Published:
        """Write the results as a version of the network the run read.

        A version is written for a failed run too, carrying the status and no outputs, or
        a failure would have nowhere to land. A solve of a model that was never saved has
        no network to author, so it writes none.

        A storage failure is reported rather than raised: whether to try again and
        whether the workflow becomes ERROR are the caller's decisions, and an exception
        crossing this seam would answer both at once.
        """
        run = self._lifecycle.run_for(job_id)
        if run.network is None or run.network.version_id is None or attempt.solved is None:
            return Published(attempt.outcome, None)
        solved = attempt.solved
        # The run says which stored network it answers for, and that is authoritative:
        # the model handed to a solve carries whatever names its caller held it under.
        solved.project_name = run.network.project
        solved.name = run.network.name
        solved.status = status_of(attempt.outcome)
        try:
            info = self._networks.add_run_version(
                SolveOutput(
                    network=solved,
                    title=f"results of run {run.run_id}",
                    run_id=run.run_id,
                    parent_version_id=run.network.version_id,
                    series=attempt.series,
                )
            )
        except (NetworkNotFoundError, VersionNotFoundError):
            # The network or the version the run read is gone, so there is nothing to
            # author against. That is a fact about the warehouse, not a fault in this
            # solve, and reporting it as one would blame the model.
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
                is_storage_failure=True,
            )
        return Published(attempt.outcome, info.version_id)

    def record(self, job_id: JobId, published: Published) -> None:
        """Report the outcome, and only then delete the handover.

        A handover the warehouse never took is what lets a fixed bug publish this work
        instead of solving it again, so a failed publish leaves it where it is.
        """
        try:
            self._lifecycle.update_job_status(
                job_id, published.outcome, output_version_id=published.output_version_id
            )
        except Exception:
            logger.exception("could not record the outcome for job %r", job_id)
        if published.output_version_id is not None:
            self._handover.discard(job_id)

    def _model_for(self, task: SolveTask) -> NetworkModel | None:
        """The version the run read. None when it is no longer stored, which is a fact
        about the warehouse rather than a fault in the model."""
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
