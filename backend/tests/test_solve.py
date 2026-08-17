"""Network.solve() wired to the runner seam."""

from __future__ import annotations

from collections.abc import Mapping

import tz_ps_pypsa
from tz_ps_datawarehouse import InMemoryResultWarehouse
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore
from tz_ps_models import OBJECTIVE, NetworkModel, RunAttribute, RunResult
from tz_ps_runner import (
    FailureReason,
    JobId,
    JobStatus,
    Runner,
    SolveFailure,
    SolverRegistry,
)
from tz_ps_runner.solve_run import SolveRun
from tz_ps_testing.fixtures import BuildDurableRunner

from tz_ps_composer.network import Network

_TIMEOUT_SECONDS = 60.0


class _Solver:
    framework = tz_ps_pypsa.FRAMEWORK_NAME

    def __init__(self, behaviour: str = "ok") -> None:
        self._behaviour = behaviour

    def is_provisioned(self) -> bool:
        return True

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> RunResult:
        if self._behaviour == "infeasible":
            raise SolveFailure(FailureReason.INFEASIBLE, detail="no feasible dispatch")
        return RunResult(
            framework_name=model.framework_name,
            attributes=(RunAttribute(name=OBJECTIVE, value=1.23),),
        )


class _RaisingExecutor:
    def solve(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        raise RuntimeError("broker unavailable")


def _network() -> Network:
    return Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)


def _durable_runner(build: BuildDurableRunner, behaviour: str = "ok") -> Runner:
    # Its own registry: SolverRegistry is first-registration-wins, so a stub added to
    # the shared runner would lose to the discovered PyPSA solver.
    solvers = SolverRegistry()
    solvers.register(_Solver(behaviour))
    return build(solvers)


def _settled(job: SolveRun) -> SolveRun:
    """The solve runs on the durable queue, so nothing is terminal until it does."""
    job.runner.terminal_future(job.run_id).result(timeout=_TIMEOUT_SECONDS)
    return job


def test_solve_on_unregistered_framework_is_a_failed_job_not_an_exception(
    build_durable_runner: BuildDurableRunner,
) -> None:
    # No solver is wired for osemosys, so this exercises resolution failure.
    runner = build_durable_runner(SolverRegistry())

    job = _settled(Network(name="n", framework="osemosys").solve(runner=runner))

    assert job.status() is JobStatus.FAILED
    outcome = job.outcome()
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.NO_SOLVER_FOUND


def test_successful_solve_reads_back_results_through_the_job(
    build_durable_runner: BuildDurableRunner,
) -> None:
    job = _settled(_network().solve(runner=_durable_runner(build_durable_runner)))

    assert job.status() is JobStatus.SUCCEEDED
    assert job.result().attribute(OBJECTIVE) == 1.23


def test_job_failure_is_a_failed_job_not_an_exception(
    build_durable_runner: BuildDurableRunner,
) -> None:
    job = _settled(_network().solve(runner=_durable_runner(build_durable_runner, "infeasible")))

    assert job.status() is JobStatus.FAILED
    outcome = job.outcome()
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.INFEASIBLE


def test_dispatch_failure_records_a_failed_job(
    run_store: SqliteRunStore, job_store: SqliteJobStore
) -> None:
    # The executor cannot even accept the work; solve() records DISPATCH_ERROR and
    # returns rather than propagating, so this one is terminal without waiting.
    runner = Runner(
        run_store=run_store,
        job_store=job_store,
        result_warehouse=InMemoryResultWarehouse(),
        executor=_RaisingExecutor(),
    )

    job = _network().solve(runner=runner)

    assert job.status() is JobStatus.FAILED
    outcome = job.outcome()
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.DISPATCH_ERROR


def test_a_replayed_idempotency_key_solves_once(
    build_durable_runner: BuildDurableRunner,
) -> None:
    runner = _durable_runner(build_durable_runner)
    network = _network()

    first = _settled(network.solve(runner=runner, idempotency_key="retry-me"))
    second = network.solve(runner=runner, idempotency_key="retry-me")

    assert second.run_id == first.run_id
    assert len(runner.list_jobs()) == 1


def test_solve_does_not_mutate_the_network(build_durable_runner: BuildDurableRunner) -> None:
    n = _network()
    before = n.model_dump()

    _settled(n.solve(runner=_durable_runner(build_durable_runner)))

    assert n.model_dump() == before
