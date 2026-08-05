"""Network.solve() wired to the runner seam."""

from __future__ import annotations

from collections.abc import Mapping

import tz_ps_pypsa
from tz_ps_datawarehouse import InMemoryResultStore
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
from tz_ps_models import NetworkModel, SolveResult
from tz_ps_runner import (
    FailureReason,
    InProcessExecutor,
    JobId,
    JobStatus,
    Runner,
    SolveFailure,
    SolverRegistry,
)

from tz_ps_composer.network import Network


class _Solver:
    framework = tz_ps_pypsa.FRAMEWORK_NAME

    def __init__(self, behaviour: str = "ok") -> None:
        self._behaviour = behaviour

    def is_provisioned(self) -> bool:
        return True

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> SolveResult:
        if self._behaviour == "infeasible":
            raise SolveFailure(FailureReason.INFEASIBLE, detail="no feasible dispatch")
        return SolveResult(network=model, objective=1.23)


class _RaisingExecutor:
    def solve(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        raise RuntimeError("broker unavailable")


def _network() -> Network:
    return Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)


def _runner(job_store: SqliteJobStore, *, solvers: SolverRegistry | None = None) -> Runner:
    return Runner(job_store=job_store, result_store=InMemoryResultStore(), solvers=solvers)


def _inline_runner(job_store: SqliteJobStore, behaviour: str = "ok") -> Runner:
    # Its own registry: SolverRegistry is first-registration-wins, so a stub added to
    # the shared runner would lose to the discovered PyPSA solver.
    solvers = SolverRegistry()
    solvers.register(_Solver(behaviour))
    runner = _runner(job_store, solvers=solvers)
    runner.executor = InProcessExecutor(runner.worker, spawn=lambda work: work())
    return runner


def _bare_runner(job_store: SqliteJobStore) -> Runner:
    """No solvers registered, so framework resolution fails."""
    runner = _runner(job_store)
    runner.executor = InProcessExecutor(runner.worker, spawn=lambda work: work())
    return runner


def test_solve_on_unregistered_framework_is_a_failed_job_not_an_exception(
    job_store: SqliteJobStore,
) -> None:
    # No solver is wired for osemosys, so this exercises resolution failure. Run
    # it inline so the job is terminal by the time solve() returns.
    job = Network(name="n", framework="osemosys").solve(runner=_bare_runner(job_store))

    assert job.status() is JobStatus.FAILED
    outcome = job.outcome()
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.NO_SOLVER_FOUND


def test_successful_solve_reads_back_results_through_the_job(job_store: SqliteJobStore) -> None:
    job = _network().solve(runner=_inline_runner(job_store))

    assert job.status() is JobStatus.SUCCEEDED
    assert job.result() == SolveResult(network=_network().model, objective=1.23)


def test_job_failure_is_a_failed_job_not_an_exception(job_store: SqliteJobStore) -> None:
    job = _network().solve(runner=_inline_runner(job_store, "infeasible"))

    assert job.status() is JobStatus.FAILED
    outcome = job.outcome()
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.INFEASIBLE


def test_dispatch_failure_records_a_failed_job(job_store: SqliteJobStore) -> None:
    # The executor cannot even accept the work; solve() records DISPATCH_ERROR
    # and returns rather than propagating.
    runner = _runner(job_store)
    runner.executor = _RaisingExecutor()

    job = _network().solve(runner=runner)

    assert job.status() is JobStatus.FAILED
    outcome = job.outcome()
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.DISPATCH_ERROR


def test_a_replayed_idempotency_key_solves_once(job_store: SqliteJobStore) -> None:
    runner = _inline_runner(job_store)
    network = _network()

    first = network.solve(runner=runner, idempotency_key="retry-me")
    second = network.solve(runner=runner, idempotency_key="retry-me")

    assert second.job_id == first.job_id
    assert len(runner.list_jobs()) == 1


def test_solve_does_not_mutate_the_network(job_store: SqliteJobStore) -> None:
    n = _network()
    before = n.model_dump()

    n.solve(runner=_inline_runner(job_store))

    assert n.model_dump() == before
