"""The Runner composition root: solve delegates and the handlers record."""

from __future__ import annotations

from collections.abc import Callable, Mapping

import pytest
from tz_ps_datawarehouse import UnknownJobError
from tz_ps_models import NetworkModel
from tz_ps_runner import FailureReason, JobId, JobStatus, Outcome, ResultRef, Runner


class _RecordingExecutor:
    def __init__(self) -> None:
        self.calls: list[JobId] = []

    def solve(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        self.calls.append(job_id)


def test_solve_creates_a_job_and_delegates_to_the_executor(
    make_runner: Callable[..., Runner],
) -> None:
    executor = _RecordingExecutor()
    r = make_runner(executor=executor)

    job_id = r.solve(NetworkModel(name="n", framework_name="pypsa"), {})

    assert executor.calls == [job_id]
    assert r.jobs.get(job_id) is not None


def test_a_replayed_idempotency_key_returns_the_first_job(
    make_runner: Callable[..., Runner],
) -> None:
    r = make_runner(executor=_RecordingExecutor())
    model = NetworkModel(name="n", framework_name="pypsa")

    first = r.solve(model, {}, idempotency_key="retry-me")
    second = r.solve(model, {}, idempotency_key="retry-me")

    assert second == first


def test_a_replayed_idempotency_key_does_not_dispatch_a_second_time(
    make_runner: Callable[..., Runner],
) -> None:
    executor = _RecordingExecutor()
    r = make_runner(executor=executor)
    model = NetworkModel(name="n", framework_name="pypsa")

    job_id = r.solve(model, {}, idempotency_key="retry-me")
    r.solve(model, {}, idempotency_key="retry-me")

    assert executor.calls == [job_id]


def test_get_job_returns_the_tracked_job(make_runner: Callable[..., Runner]) -> None:
    r = make_runner()
    job_id = r.jobs.create().job_id

    assert r.get_job(job_id).job_id == job_id


def test_get_job_raises_for_an_unknown_job(make_runner: Callable[..., Runner]) -> None:
    with pytest.raises(UnknownJobError):
        make_runner().get_job(JobId("nope"))


def test_list_jobs_returns_every_tracked_job(make_runner: Callable[..., Runner]) -> None:
    r = make_runner()
    first = r.jobs.create().job_id
    second = r.jobs.create().job_id

    assert {job.job_id for job in r.list_jobs()} == {first, second}


def test_update_job_status_records_the_outcome(make_runner: Callable[..., Runner]) -> None:
    r = make_runner()
    job_id = r.jobs.create().job_id

    r.update_job_status(job_id, Outcome.failure(FailureReason.INFEASIBLE))

    job = r.jobs.get(job_id)
    assert job is not None
    assert job.status is JobStatus.FAILED


def test_update_job_status_is_idempotent(make_runner: Callable[..., Runner]) -> None:
    r = make_runner()
    job_id = r.jobs.create().job_id
    first = Outcome.success(ResultRef(key="results/first"))

    r.update_job_status(job_id, first)
    # A redelivery of the same terminal status is a no-op; first write wins.
    r.update_job_status(job_id, Outcome.success(ResultRef(key="results/second")))

    job = r.jobs.get(job_id)
    assert job is not None
    assert job.outcome == first
