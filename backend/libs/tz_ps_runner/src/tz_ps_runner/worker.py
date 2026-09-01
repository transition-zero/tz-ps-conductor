"""LocalSolveWorker — the in-process solve use-case: resolve a framework's solver,
compute, and report the outcome.

It reports through the same inbound seam as the remote path (``mark_running`` /
``update_job_status``), so job completion has exactly one definition. The remote path
is a different ``Executor`` that publishes a 'solve' event and receives a reply event
via that seam; it never invokes this worker.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import NamedTuple, Protocol

from tz_ps_datawarehouse import (
    NetworkNotFoundError,
    NetworkWarehouse,
    SolveOutput,
    VersionNotFoundError,
)
from tz_ps_models import (
    FailureReason,
    JobStatus,
    NetworkModel,
    Outcome,
    RecordResult,
    Run,
    SolvedSeriesSet,
    VersionId,
)
from tz_ps_ports import SolveFailure, Solver, SolveRequest, TransientSolveError

from tz_ps_runner.errors import UnknownSolverError
from tz_ps_runner.fold import apply_results, status_of, without_results
from tz_ps_runner.handover import HandoverSpace
from tz_ps_runner.registry import SolverRegistry

logger = logging.getLogger(__name__)


class JobLifecycle(Protocol):
    """The inbound seam the worker reports to: 'started' and 'finished'."""

    def run_for(self, job_id: str) -> Run:
        """The solve this job is an attempt at, with the network and version it read."""
        ...

    def mark_running(self, job_id: str) -> JobStatus: ...

    def update_job_status(
        self, job_id: str, outcome: Outcome, *, output_version_id: VersionId | None = None
    ) -> RecordResult: ...


class _Computed(NamedTuple):
    outcome: Outcome
    solved: NetworkModel | None
    """The network carrying the solve's scalars and statics, or None when it produced
    nothing. The per-timestep values are not here: they are in ``series``."""

    series: SolvedSeriesSet | None = None
    """Where the solve wrote its bulk series, or None for a solver that writes none."""


class _Authored(NamedTuple):
    outcome: Outcome
    output_version_id: VersionId | None

    can_publish_later: bool = False
    """Whether a later publish could still write this version: true only when the write
    itself failed, and false when there is nothing to author against."""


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

    def run(self, job_id: str, model: NetworkModel, params: Mapping[str, object]) -> None:
        """Compute the solve and report its outcome.

        Raises ``TransientSolveError`` without recording anything: the caller owns the
        retry, and a recorded outcome would make the job terminal. Every other failure
        is recorded, since an escape would strand the job in RUNNING.
        """
        try:
            computed = self._compute(job_id, model, params)
        except TransientSolveError:
            raise
        except Exception as exc:
            logger.exception("solver failed for job %r", job_id)
            computed = _Computed(
                Outcome.failure(FailureReason.SOLVER_ERROR, f"{type(exc).__name__}: {exc}"),
                None,
            )

        authored = self._authored_or_recorded(job_id, model, computed)
        try:
            self._lifecycle.update_job_status(
                job_id, authored.outcome, output_version_id=authored.output_version_id
            )
        except Exception:
            logger.exception("could not record the outcome for job %r", job_id)
        if not authored.can_publish_later:
            # A handover the warehouse never took is what lets a fixed bug publish this
            # work instead of solving it again; every other handover is dead weight.
            self._handover.discard(job_id)

    def _compute(self, job_id: str, model: NetworkModel, params: Mapping[str, object]) -> _Computed:
        """Run the solve and translate its result — success or failure — into an Outcome."""
        try:
            solver = self._get_solver(model.framework_name)
            self._lifecycle.mark_running(job_id)
            results = solver.solve(
                SolveRequest(model, params, self._handover.destination_for(job_id))
            )
            return _Computed(Outcome.success(), apply_results(model, results), results.series)
        except TransientSolveError:
            raise
        except SolveFailure as failure:
            return _Computed(Outcome.failure(failure.reason, failure.detail), None)
        except Exception as exc:
            return _Computed(
                Outcome.failure(FailureReason.SOLVER_ERROR, f"{type(exc).__name__}: {exc}"), None
            )

    def _authored_or_recorded(
        self, job_id: str, model: NetworkModel, computed: _Computed
    ) -> _Authored:
        """``_author`` inside the promise ``run`` makes. It reads the run before it
        writes anything, so an escape here would leave ``mark_running`` as the job's
        last recorded state and nothing but the start-up sweep would move it.
        """
        try:
            return self._author(job_id, model, computed)
        except Exception as exc:
            logger.exception("could not author a version for job %r", job_id)
            return _Authored(
                Outcome.failure(FailureReason.STORAGE_ERROR, f"{type(exc).__name__}: {exc}"),
                None,
                can_publish_later=True,
            )

    def _author(self, job_id: str, model: NetworkModel, computed: _Computed) -> _Authored:
        """Write the results as a version of the network the run read.

        A version is written for a failed run too, carrying the status and no outputs, or
        a failure would have nowhere to land. A solve of a model that was never saved has
        no network to author, so it writes none.
        """
        run = self._lifecycle.run_for(job_id)
        if run.network is None or run.network.version_id is None:
            return _Authored(computed.outcome, None)
        solved = computed.solved if computed.solved is not None else without_results(model)
        # The run says which stored network it answers for, and that is authoritative:
        # the model handed to a solve carries whatever names its caller held it under.
        solved.project_name = run.network.project
        solved.name = run.network.name
        solved.status = status_of(computed.outcome)
        try:
            info = self._networks.add_run_version(
                SolveOutput(
                    network=solved,
                    title=f"results of run {run.run_id}",
                    run_id=run.run_id,
                    attempt_id=job_id,
                    parent_version_id=run.network.version_id,
                    series=computed.series,
                )
            )
        except (NetworkNotFoundError, VersionNotFoundError):
            # The network or the version the run read is gone, so there is nothing to
            # author against. That is a fact about the warehouse, not a fault in this
            # solve, and reporting it as one would blame the model.
            logger.warning(
                "job %r solved a network that is no longer stored; no version written", job_id
            )
            return _Authored(computed.outcome, None)
        except Exception as exc:
            logger.exception("could not write a version for job %r", job_id)
            if not computed.outcome.is_success:
                # The solve already failed; the failed write is not what to report.
                return _Authored(computed.outcome, None, can_publish_later=True)
            return _Authored(
                Outcome.failure(FailureReason.STORAGE_ERROR, f"{type(exc).__name__}: {exc}"),
                None,
                can_publish_later=True,
            )
        return _Authored(computed.outcome, info.version_id)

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
