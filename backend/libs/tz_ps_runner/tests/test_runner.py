"""The Runner composition root: solve delegates and the handlers record."""

from __future__ import annotations

from collections.abc import Mapping

import pytest
from tz_ps_datawarehouse import (
    DurableRunStore,
    InMemoryResultWarehouse,
    RunRequest,
    RunStore,
    UnknownRunError,
)
from tz_ps_models import NetworkModel, NetworkRef, RunId, VersionId
from tz_ps_runner import Executor, FailureReason, JobId, JobStatus, Outcome, Runner

BASELINE = NetworkRef(project="acme", name="baseline", version_id=VersionId("v1"))
MODEL = NetworkModel(name="n", framework_name="pypsa")


class _RecordingExecutor:
    """Stands in for the durable executor, which records the workflow it enqueues."""

    def __init__(self, store: DurableRunStore) -> None:
        self.calls: list[JobId] = []
        self._store = store

    def solve(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        self.calls.append(job_id)
        self._store.record_dispatch(job_id, f"workflow-{job_id}")


def _runner_dispatching_to(run_store: RunStore, executor: Executor) -> Runner:
    return Runner(
        run_store=run_store,
        result_warehouse=InMemoryResultWarehouse(),
        executor=executor,
    )


def test_solve_creates_a_job_and_delegates_to_the_executor(run_store: DurableRunStore) -> None:
    executor = _RecordingExecutor(run_store)
    runner = _runner_dispatching_to(run_store, executor)

    run_id = runner.solve(MODEL, {})

    assert executor.calls == [runner.latest_attempt(run_id).job_id]


def test_solve_records_the_run_the_job_attempts(run_store: DurableRunStore) -> None:
    runner = _runner_dispatching_to(run_store, _RecordingExecutor(run_store))

    run_id = runner.solve(MODEL, {"solver": "highs"}, network=BASELINE)

    run = run_store.get(run_id)
    assert run.network == BASELINE
    assert run.solve_params == {"solver": "highs"}


def test_a_replayed_idempotency_key_returns_the_first_job(run_store: DurableRunStore) -> None:
    runner = _runner_dispatching_to(run_store, _RecordingExecutor(run_store))

    first = runner.solve(MODEL, {}, idempotency_key="retry-me")
    second = runner.solve(MODEL, {}, idempotency_key="retry-me")

    assert second == first


def test_a_replayed_idempotency_key_does_not_dispatch_a_second_time(
    run_store: DurableRunStore,
) -> None:
    executor = _RecordingExecutor(run_store)
    runner = _runner_dispatching_to(run_store, executor)

    run_id = runner.solve(MODEL, {}, idempotency_key="retry-me")
    runner.solve(MODEL, {}, idempotency_key="retry-me")

    assert executor.calls == [runner.latest_attempt(run_id).job_id]


def test_a_replayed_submission_dispatches_a_job_nothing_ran(run_store: DurableRunStore) -> None:
    """A crash between recording the submission and handing it over leaves a job no
    executor ever saw; the client's retry is what repairs it."""
    executor = _RecordingExecutor(run_store)
    runner = _runner_dispatching_to(run_store, executor)
    stranded = run_store.submit(RunRequest(), idempotency_key="retry-me")

    runner.solve(MODEL, {}, idempotency_key="retry-me")

    assert executor.calls == [stranded.job_id]


def test_the_latest_attempt_is_the_run_s_most_recent_job(runner: Runner, run_id: RunId) -> None:
    runner.runs.create_job(run_id)
    retried = runner.runs.create_job(run_id)

    assert runner.latest_attempt(run_id).job_id == retried


def test_reading_an_unknown_run_raises(runner: Runner) -> None:
    with pytest.raises(UnknownRunError):
        runner.status(RunId("nope"))


def test_list_jobs_returns_every_tracked_job(runner: Runner, run_id: RunId) -> None:
    first = runner.runs.create_job(run_id)
    second = runner.runs.create_job(run_id)

    assert {first, second} <= {job.job_id for job in runner.list_jobs()}


def test_update_job_status_records_the_outcome(runner: Runner, run_id: RunId) -> None:
    job_id = runner.runs.create_job(run_id)

    runner.update_job_status(job_id, Outcome.failure(FailureReason.INFEASIBLE))

    job = runner.runs.get_job(job_id)
    assert job.status is JobStatus.FAILED


def test_update_job_status_is_idempotent(runner: Runner, run_id: RunId) -> None:
    job_id = runner.runs.create_job(run_id)
    first = Outcome.success()

    runner.update_job_status(job_id, first)
    # A redelivery of the same terminal status is a no-op; first write wins.
    runner.update_job_status(job_id, Outcome.success())

    job = runner.runs.get_job(job_id)
    assert job.outcome == first


def test_a_successful_completion_finishes_the_run(runner: Runner, run_id: RunId) -> None:
    job_id = runner.runs.create_job(run_id)

    runner.update_job_status(job_id, Outcome.success())

    assert runner.get_run(run_id).finished_at is not None
