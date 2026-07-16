"""Phase 1: JobHandle — what solve() hands back.

The caller only ever holds a job id (inside the handle). status/outcome are read
through the JobStore; result() resolves the ResultRef through the ResultStore.
The same handle works whether the job finished inline (v1) or hours later.
"""

from __future__ import annotations

import pytest
from tz_ps_runner import (
    FailureReason,
    InMemoryJobStore,
    InMemoryResultStore,
    JobHandle,
    JobStatus,
    Outcome,
)


def _handle() -> tuple[JobHandle, InMemoryJobStore, InMemoryResultStore]:
    jobs = InMemoryJobStore()
    results = InMemoryResultStore()
    job_id = jobs.create()
    return JobHandle(job_id=job_id, jobs=jobs, results=results), jobs, results


def test_handle_reports_submitted_before_completion() -> None:
    handle, _jobs, _results = _handle()

    assert handle.status() is JobStatus.SUBMITTED
    assert handle.outcome() is None


def test_result_resolves_the_reference_through_the_result_store() -> None:
    handle, jobs, results = _handle()
    ref = results.put({"objective": 1.0})
    jobs.record_outcome(handle.job_id, Outcome.success(ref))

    assert handle.status() is JobStatus.SUCCEEDED
    assert handle.result() == {"objective": 1.0}


def test_result_before_success_raises() -> None:
    handle, jobs, _results = _handle()
    jobs.record_outcome(handle.job_id, Outcome.failure(FailureReason.INFEASIBLE))

    with pytest.raises(ValueError):
        handle.result()
