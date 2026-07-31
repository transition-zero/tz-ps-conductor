"""The Runner composition root: solve delegates, handlers record, reset is fresh."""

from __future__ import annotations

from collections.abc import Mapping

import pytest
from tz_ps_models import NetworkModel
from tz_ps_runner import (
    FailureReason,
    JobId,
    JobStatus,
    Outcome,
    ResultRef,
    Runner,
    UnknownJobError,
)


class _RecordingExecutor:
    def __init__(self) -> None:
        self.calls: list[JobId] = []

    def solve(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        self.calls.append(job_id)


def test_solve_creates_a_job_and_delegates_to_the_executor() -> None:
    executor = _RecordingExecutor()
    r = Runner(executor=executor)

    job_id = r.solve(NetworkModel(name="n", framework_name="pypsa"), {})

    assert executor.calls == [job_id]
    assert r.jobs.get(job_id) is not None


def test_get_job_returns_the_tracked_job() -> None:
    r = Runner()
    job_id = r.jobs.create()

    assert r.get_job(job_id).job_id == job_id


def test_get_job_raises_for_an_unknown_job() -> None:
    with pytest.raises(UnknownJobError):
        Runner().get_job(JobId("nope"))


def test_list_jobs_returns_every_tracked_job() -> None:
    r = Runner()
    first = r.jobs.create()
    second = r.jobs.create()

    assert {job.job_id for job in r.list_jobs()} == {first, second}


def test_update_job_status_records_the_outcome() -> None:
    r = Runner()
    job_id = r.jobs.create()

    r.update_job_status(job_id, Outcome.failure(FailureReason.INFEASIBLE))

    job = r.jobs.get(job_id)
    assert job is not None
    assert job.status is JobStatus.FAILED


def test_update_job_status_is_idempotent() -> None:
    r = Runner()
    job_id = r.jobs.create()
    first = Outcome.success(ResultRef(key="results/first"))

    r.update_job_status(job_id, first)
    # A redelivery of the same terminal status is a no-op; first write wins.
    r.update_job_status(job_id, Outcome.success(ResultRef(key="results/second")))

    job = r.jobs.get(job_id)
    assert job is not None
    assert job.outcome == first


def test_reset_gives_fresh_state() -> None:
    r = Runner()
    job_id = r.jobs.create()

    r.reset()

    assert r.jobs.get(job_id) is None
