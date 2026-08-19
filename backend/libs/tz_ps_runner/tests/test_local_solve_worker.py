"""LocalSolveWorker.run: resolve a framework's solver, compute, and record the outcome."""

from __future__ import annotations

from collections.abc import Mapping

import pytest
from tz_ps_datawarehouse import InMemoryResultWarehouse, RunRequest, RunStore
from tz_ps_models import OBJECTIVE, NetworkModel, RecordResult, RunAttribute, RunId, RunResult
from tz_ps_ports import Executor, TransientSolveError
from tz_ps_runner import (
    FailureReason,
    JobId,
    JobStatus,
    Outcome,
    Runner,
    SolveFailure,
)


class _Solver:
    framework = "faux"

    def __init__(self, behaviour: str) -> None:
        self._behaviour = behaviour

    def is_provisioned(self) -> bool:
        return self._behaviour != "unprovisioned"

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> RunResult:
        if self._behaviour == "infeasible":
            raise SolveFailure(FailureReason.INFEASIBLE, detail="no feasible dispatch")
        if self._behaviour == "boom":
            raise RuntimeError("solver crashed")
        if self._behaviour == "transient":
            raise TransientSolveError("licence server refused the connection")
        return RunResult(
            framework_name=model.framework_name,
            attributes=(RunAttribute(name=OBJECTIVE, value=1.0),),
        )


def _run(runner: Runner, run_id: RunId, behaviour: str) -> tuple[Outcome, JobId]:
    runner.solvers.register(_Solver(behaviour))
    job_id = runner.runs.create_job(run_id)
    runner.worker.run(job_id, NetworkModel(name="n", framework_name="faux"), {})
    job = runner.runs.get_job(job_id)
    assert job.outcome is not None
    return job.outcome, job_id


def test_success_stores_results_and_succeeds(runner: Runner, run_id: RunId) -> None:
    outcome, job_id = _run(runner, run_id, "ok")
    assert outcome.is_success is True
    # Keyed by the run, not the attempt: a retry answers for the same solve.
    result = runner.results.get(runner.run_of(job_id))
    assert isinstance(result, RunResult)
    assert result.attribute(OBJECTIVE) == 1.0


def test_a_redelivered_success_is_recorded_although_the_results_are_stored(
    runner: Runner, run_id: RunId
) -> None:
    """A completion that published its results and then failed to record them arrives
    again; the redelivery must finish the run rather than read as already done."""
    runner.results.put(run_id, RunResult(framework_name="faux"))

    outcome, _ = _run(runner, run_id, "ok")

    assert outcome.is_success is True
    assert runner.runs.get(run_id).finished_at is not None


def test_solve_failure_maps_its_reason(runner: Runner, run_id: RunId) -> None:
    outcome, _ = _run(runner, run_id, "infeasible")
    assert outcome.failure_reason is FailureReason.INFEASIBLE
    assert outcome.detail == "no feasible dispatch"


def test_unexpected_exception_is_recorded_as_solver_error(runner: Runner, run_id: RunId) -> None:
    outcome, _ = _run(runner, run_id, "boom")
    assert outcome.failure_reason is FailureReason.SOLVER_ERROR
    assert "RuntimeError" in (outcome.detail or "")


def test_unprovisioned_solver_fails_cleanly(runner: Runner, run_id: RunId) -> None:
    outcome, _ = _run(runner, run_id, "unprovisioned")
    assert outcome.failure_reason is FailureReason.SOLVER_NOT_PROVISIONED


def test_no_solver_for_framework_is_no_solver_found(runner: Runner, run_id: RunId) -> None:
    job_id = runner.runs.create_job(run_id)
    runner.worker.run(job_id, NetworkModel(name="n", framework_name="unregistered"), {})
    job = runner.runs.get_job(job_id)
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.NO_SOLVER_FOUND


def test_a_transient_failure_escapes_the_worker(runner: Runner, run_id: RunId) -> None:
    runner.solvers.register(_Solver("transient"))
    job_id = runner.runs.create_job(run_id)

    with pytest.raises(TransientSolveError):
        runner.worker.run(job_id, NetworkModel(name="n", framework_name="faux"), {})


def test_a_transient_failure_records_no_outcome(runner: Runner, run_id: RunId) -> None:
    # Recording here would make the job terminal and there would be nothing left to
    # retry.
    runner.solvers.register(_Solver("transient"))
    job_id = runner.runs.create_job(run_id)

    with pytest.raises(TransientSolveError):
        runner.worker.run(job_id, NetworkModel(name="n", framework_name="faux"), {})

    job = runner.runs.get_job(job_id)
    assert job.outcome is None
    assert job.status is not JobStatus.FAILED


def test_a_malformed_solve_failure_still_reaches_a_terminal_state(
    runner: Runner, run_id: RunId
) -> None:
    # worker.run raises only TransientSolveError; every other escape would leave the
    # job in RUNNING for good. A SolveFailure carrying UNKNOWN with no detail is
    # rejected at construction now, so fake the shape a non-conforming solver could
    # still produce and check the guarantee holds on its own.
    malformed = SolveFailure(FailureReason.INFEASIBLE, detail="placeholder")
    malformed.reason = FailureReason.UNKNOWN
    malformed.detail = None

    class _Malformed:
        framework = "faux"

        def is_provisioned(self) -> bool:
            return True

        def solve(self, model: NetworkModel, params: Mapping[str, object]) -> RunResult:
            raise malformed

    runner.solvers.register(_Malformed())
    job_id = runner.runs.create_job(run_id)

    runner.worker.run(job_id, NetworkModel(name="n", framework_name="faux"), {})

    job = runner.runs.get_job(job_id)
    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.SOLVER_ERROR


def test_a_warehouse_that_cannot_store_the_results_is_not_a_solver_error(
    run_store: RunStore, runner_executor: Executor
) -> None:
    """The solve returned, so a full disk must not read as a bad network."""

    class _UnwritableWarehouse(InMemoryResultWarehouse):
        def put(self, run_id: RunId, results: RunResult) -> RecordResult:
            raise OSError("no space left on device")

    runner = Runner(
        run_store=run_store,
        result_warehouse=_UnwritableWarehouse(),
        executor=runner_executor,
    )

    outcome, _ = _run(runner, run_store.submit(RunRequest()).run_id, "ok")

    assert outcome.failure_reason is FailureReason.STORAGE_ERROR
    assert outcome.detail is not None
    assert "no space left on device" in outcome.detail


def test_a_store_that_cannot_record_does_not_kill_the_caller(
    unreachable_run_store: RunStore, runner_executor: Executor
) -> None:
    runner = Runner(
        run_store=unreachable_run_store,
        result_warehouse=InMemoryResultWarehouse(),
        executor=runner_executor,
    )
    run_id = unreachable_run_store.submit(RunRequest()).run_id
    runner.solvers.register(_Solver("ok"))
    job_id = runner.runs.create_job(run_id)

    runner.worker.run(job_id, NetworkModel(name="n", framework_name="faux"), {})  # must not raise
