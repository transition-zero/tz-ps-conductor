"""The Runner composition root: solve delegates and the handlers record."""

from __future__ import annotations

from collections.abc import Mapping

import pytest
from tz_ps_datawarehouse import InMemoryResultWarehouse, JobStore, RunStore, UnknownJobError
from tz_ps_models import NetworkModel, NetworkRef, RunId, VersionId
from tz_ps_runner import Executor, FailureReason, JobId, JobStatus, Outcome, ResultRef, Runner

RUN = RunId("run-1")
BASELINE = NetworkRef(project="acme", name="baseline", version_id=VersionId("v1"))


class _RecordingExecutor:
    def __init__(self) -> None:
        self.calls: list[JobId] = []

    def solve(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        self.calls.append(job_id)


def _runner_dispatching_to(run_store: RunStore, job_store: JobStore, executor: Executor) -> Runner:
    return Runner(
        run_store=run_store,
        job_store=job_store,
        result_warehouse=InMemoryResultWarehouse(),
        executor=executor,
    )


def test_solve_creates_a_job_and_delegates_to_the_executor(
    run_store: RunStore, job_store: JobStore
) -> None:
    executor = _RecordingExecutor()
    runner = _runner_dispatching_to(run_store, job_store, executor)

    job_id = runner.solve(NetworkModel(name="n", framework_name="pypsa"), {})

    assert executor.calls == [job_id]
    assert runner.jobs.exists(job_id)


def test_solve_records_the_run_the_job_attempts(run_store: RunStore, job_store: JobStore) -> None:
    runner = _runner_dispatching_to(run_store, job_store, _RecordingExecutor())

    job_id = runner.solve(
        NetworkModel(name="n", framework_name="pypsa"), {"solver": "highs"}, network=BASELINE
    )

    run = run_store.get(runner.get_job(job_id).run_id)
    assert run.network == BASELINE
    assert run.solve_params == {"solver": "highs"}


def test_a_replayed_idempotency_key_returns_the_first_job(
    run_store: RunStore, job_store: JobStore
) -> None:
    runner = _runner_dispatching_to(run_store, job_store, _RecordingExecutor())
    model = NetworkModel(name="n", framework_name="pypsa")

    first = runner.solve(model, {}, idempotency_key="retry-me")
    second = runner.solve(model, {}, idempotency_key="retry-me")

    assert second == first


def test_a_replayed_idempotency_key_does_not_dispatch_a_second_time(
    run_store: RunStore, job_store: JobStore
) -> None:
    executor = _RecordingExecutor()
    runner = _runner_dispatching_to(run_store, job_store, executor)
    model = NetworkModel(name="n", framework_name="pypsa")

    job_id = runner.solve(model, {}, idempotency_key="retry-me")
    runner.solve(model, {}, idempotency_key="retry-me")

    assert executor.calls == [job_id]


def test_get_job_returns_the_tracked_job(runner: Runner) -> None:
    job_id = runner.jobs.create(RUN)

    assert runner.get_job(job_id).job_id == job_id


def test_get_job_raises_for_an_unknown_job(runner: Runner) -> None:
    with pytest.raises(UnknownJobError):
        runner.get_job(JobId("nope"))


def test_list_jobs_returns_every_tracked_job(runner: Runner) -> None:
    first = runner.jobs.create(RUN)
    second = runner.jobs.create(RUN)

    assert {job.job_id for job in runner.list_jobs()} == {first, second}


def test_update_job_status_records_the_outcome(runner: Runner) -> None:
    job_id = runner.jobs.create(RUN)

    runner.update_job_status(job_id, Outcome.failure(FailureReason.INFEASIBLE))

    job = runner.jobs.get(job_id)
    assert job.status is JobStatus.FAILED


def test_update_job_status_is_idempotent(runner: Runner) -> None:
    job_id = runner.jobs.create(RUN)
    first = Outcome.success(ResultRef(key="results/first"))

    runner.update_job_status(job_id, first)
    # A redelivery of the same terminal status is a no-op; first write wins.
    runner.update_job_status(job_id, Outcome.success(ResultRef(key="results/second")))

    job = runner.jobs.get(job_id)
    assert job.outcome == first
