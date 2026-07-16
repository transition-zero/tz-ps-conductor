"""The remote executor: fire-and-forget dispatch + inbound completion."""

from __future__ import annotations

from collections.abc import Mapping

from tz_ps_dw_models import NetworkModel
from tz_ps_executor_remote import handle_completion, handle_started
from tz_ps_executor_remote.remote import RemoteExecutor
from tz_ps_runner import (
    FailureReason,
    JobId,
    JobStatus,
    Outcome,
    Runner,
    runner,
)


def _model() -> NetworkModel:
    return NetworkModel(name="n", framework="osemosys")


def test_solve_without_a_transport_fails_cleanly() -> None:
    job_id = runner.jobs.create()

    RemoteExecutor().solve(job_id, _model(), {})

    job = runner.jobs.get(job_id)
    assert job is not None
    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.TRANSPORT_NOT_CONFIGURED


def test_an_owned_runner_is_reported_to_rather_than_the_ambient_one() -> None:
    # The job lives in the owning Runner's store, so that is where the outcome must
    # land; reporting to the ambient runner raises UnknownJobError, which Runner.solve
    # would relabel DISPATCH_ERROR and lose the real reason.
    owned = Runner()
    owned.executor = RemoteExecutor(on_outcome=owned.update_job_status)

    handle = owned.solve(_model(), {})

    job = owned.jobs.get(handle.job_id)
    assert job is not None
    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.TRANSPORT_NOT_CONFIGURED
    # The ambient runner never heard of this job.
    assert runner.jobs.get(handle.job_id) is None


def test_solve_dispatches_and_returns_without_a_result() -> None:
    dispatched: list[tuple[JobId, str]] = []

    def dispatch(job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        dispatched.append((job_id, model.framework))

    job_id = runner.jobs.create()
    RemoteExecutor(dispatch=dispatch).solve(job_id, _model(), {})

    # The job was handed to the transport, and is still pending — no result yet.
    assert dispatched == [(job_id, "osemosys")]
    job = runner.jobs.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUBMITTED


def test_inbound_events_drive_the_job_to_completion() -> None:
    # Simulate the remote service reporting back: started, then succeeded.
    job_id = runner.jobs.create()
    RemoteExecutor(dispatch=lambda *a: None).solve(job_id, _model(), {})

    handle_started(job_id)
    assert runner.jobs.get(job_id).status is JobStatus.RUNNING  # type: ignore[union-attr]

    ref = runner.results.put({"objective": 12.0})
    handle_completion(job_id, Outcome.success(ref))

    job = runner.jobs.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED
    assert job.outcome is not None
    assert job.outcome.result_ref == ref
