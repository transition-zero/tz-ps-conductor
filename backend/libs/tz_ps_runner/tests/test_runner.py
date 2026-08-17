"""The Runner composition root: solve delegates and the handlers record."""

from __future__ import annotations

from collections.abc import Mapping

import pytest
from tz_ps_datawarehouse import InMemoryResultWarehouse, JobStore, RunStore, UnknownRunError
from tz_ps_models import NetworkModel, NetworkRef, RunId, VersionId
from tz_ps_runner import Executor, FailureReason, JobId, JobStatus, Outcome, Runner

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

    run_id = runner.solve(NetworkModel(name="n", framework_name="pypsa"), {})

    assert executor.calls == [runner.latest_attempt(run_id).job_id]


def test_solve_records_the_run_the_job_attempts(run_store: RunStore, job_store: JobStore) -> None:
    runner = _runner_dispatching_to(run_store, job_store, _RecordingExecutor())

    run_id = runner.solve(
        NetworkModel(name="n", framework_name="pypsa"), {"solver": "highs"}, network=BASELINE
    )

    run = run_store.get(run_id)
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

    run_id = runner.solve(model, {}, idempotency_key="retry-me")
    runner.solve(model, {}, idempotency_key="retry-me")

    assert executor.calls == [runner.latest_attempt(run_id).job_id]


def test_the_latest_attempt_is_the_run_s_most_recent_job(runner: Runner, run_id: RunId) -> None:
    runner.jobs.create(run_id)
    retried = runner.jobs.create(run_id)

    assert runner.latest_attempt(run_id).job_id == retried


def test_reading_an_unknown_run_raises(runner: Runner) -> None:
    with pytest.raises(UnknownRunError):
        runner.status(RunId("nope"))


def test_list_jobs_returns_every_tracked_job(runner: Runner, run_id: RunId) -> None:
    first = runner.jobs.create(run_id)
    second = runner.jobs.create(run_id)

    assert {job.job_id for job in runner.list_jobs()} == {first, second}


def test_update_job_status_records_the_outcome(runner: Runner, run_id: RunId) -> None:
    job_id = runner.jobs.create(run_id)

    runner.update_job_status(job_id, Outcome.failure(FailureReason.INFEASIBLE))

    job = runner.jobs.get(job_id)
    assert job.status is JobStatus.FAILED


def test_update_job_status_is_idempotent(runner: Runner, run_id: RunId) -> None:
    job_id = runner.jobs.create(run_id)
    first = Outcome.success()

    runner.update_job_status(job_id, first)
    # A redelivery of the same terminal status is a no-op; first write wins.
    runner.update_job_status(job_id, Outcome.success())

    job = runner.jobs.get(job_id)
    assert job.outcome == first
