"""LocalSolveWorker.run: resolve a framework's solver, compute, and record the outcome."""

from __future__ import annotations

from collections.abc import Mapping

from tz_ps_datawarehouse import InMemoryJobStore, InMemoryResultStore
from tz_ps_models import NetworkModel, SolveResult
from tz_ps_runner import (
    FailureReason,
    JobId,
    JobStatus,
    Outcome,
    RecordResult,
    Runner,
    SolveFailure,
)


class _Solver:
    framework = "faux"

    def __init__(self, behaviour: str) -> None:
        self._behaviour = behaviour

    def is_provisioned(self) -> bool:
        return self._behaviour != "unprovisioned"

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> SolveResult:
        if self._behaviour == "infeasible":
            raise SolveFailure(FailureReason.INFEASIBLE, detail="no feasible dispatch")
        if self._behaviour == "boom":
            raise RuntimeError("solver crashed")
        return SolveResult(network=model, objective=1.0)


def _run(runner: Runner, behaviour: str) -> Outcome:
    runner.solvers.register(_Solver(behaviour))
    job_id = runner.jobs.create().job_id
    runner.worker.run(job_id, NetworkModel(name="n", framework_name="faux"), {})
    job = runner.jobs.get(job_id)
    assert job is not None
    assert job.outcome is not None
    return job.outcome


def test_success_stores_results_and_succeeds(runner: Runner) -> None:
    outcome = _run(runner, "ok")
    assert outcome.is_success is True
    assert outcome.result_ref is not None
    result = runner.results.get(outcome.result_ref)
    assert isinstance(result, SolveResult)
    assert result.network.name == "n"


def test_solve_failure_maps_its_reason(runner: Runner) -> None:
    outcome = _run(runner, "infeasible")
    assert outcome.failure_reason is FailureReason.INFEASIBLE
    assert outcome.detail == "no feasible dispatch"


def test_unexpected_exception_is_recorded_as_solver_error(runner: Runner) -> None:
    outcome = _run(runner, "boom")
    assert outcome.failure_reason is FailureReason.SOLVER_ERROR
    assert "RuntimeError" in (outcome.detail or "")


def test_unprovisioned_solver_fails_cleanly(runner: Runner) -> None:
    outcome = _run(runner, "unprovisioned")
    assert outcome.failure_reason is FailureReason.SOLVER_NOT_PROVISIONED


def test_no_solver_for_framework_is_no_solver_found(runner: Runner) -> None:
    job_id = runner.jobs.create().job_id
    runner.worker.run(job_id, NetworkModel(name="n", framework_name="unregistered"), {})
    job = runner.jobs.get(job_id)
    assert job is not None
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.NO_SOLVER_FOUND


def test_a_malformed_solve_failure_still_reaches_a_terminal_state(runner: Runner) -> None:
    # worker.run promises never to raise, and it runs on a worker thread where an
    # escape would go to stderr and nowhere else, stranding the job in RUNNING for
    # good. A SolveFailure carrying UNKNOWN with no detail is rejected at
    # construction now, so fake the shape a non-conforming solver could still
    # produce and check the guarantee holds on its own.
    malformed = SolveFailure(FailureReason.INFEASIBLE, detail="placeholder")
    malformed.reason = FailureReason.UNKNOWN
    malformed.detail = None

    class _Malformed:
        framework = "faux"

        def is_provisioned(self) -> bool:
            return True

        def solve(self, model: NetworkModel, params: Mapping[str, object]) -> SolveResult:
            raise malformed

    runner.solvers.register(_Malformed())
    job_id = runner.jobs.create().job_id

    runner.worker.run(job_id, NetworkModel(name="n", framework_name="faux"), {})

    job = runner.jobs.get(job_id)
    assert job is not None
    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.SOLVER_ERROR


def test_a_store_that_cannot_record_does_not_kill_the_caller() -> None:
    class _BrokenStore(InMemoryJobStore):
        def record_outcome(self, job_id: JobId, outcome: Outcome) -> RecordResult:
            raise RuntimeError("store unreachable")

    runner = Runner(job_store=_BrokenStore(), result_store=InMemoryResultStore())
    runner.solvers.register(_Solver("ok"))
    job_id = runner.jobs.create().job_id

    runner.worker.run(job_id, NetworkModel(name="n", framework_name="faux"), {})  # must not raise
