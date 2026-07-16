"""Phase 2: complete_job — the single inbound push target.

Every transport (inline v1, later a queue/webhook/worker) converges here to
report a job done. It crosses the boundary as (job_id, outcome) primitives and
is idempotent, because completions get delivered more than once.
"""

from __future__ import annotations

import pytest
from tz_ps_runner import (
    FailureReason,
    InMemoryJobStore,
    JobId,
    JobStatus,
    Outcome,
    ResultRef,
    UnknownJobError,
    complete_job,
)


def test_complete_job_records_the_outcome() -> None:
    store = InMemoryJobStore()
    job_id = store.create()

    complete_job(store, job_id, Outcome.success(ResultRef(key="results/x")))

    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED


def test_complete_job_is_idempotent_on_redelivery() -> None:
    store = InMemoryJobStore()
    job_id = store.create()
    first = Outcome.success(ResultRef(key="results/first"))

    complete_job(store, job_id, first)
    complete_job(store, job_id, Outcome.failure(FailureReason.INFEASIBLE))

    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED
    assert job.outcome == first


def test_complete_job_for_unknown_job_raises() -> None:
    store = InMemoryJobStore()

    with pytest.raises(UnknownJobError):
        complete_job(
            store, JobId("no-such-job"), Outcome.failure(FailureReason.UNKNOWN, detail="boom")
        )
