"""The remote executor: fire-and-forget dispatch + inbound completion."""

from __future__ import annotations

from collections.abc import Mapping

from tz_ps_dw_models import NetworkModel
from tz_ps_executor_remote import handle_completion, handle_started
from tz_ps_executor_remote.remote import RemoteExecutor
from tz_ps_runner import (
    Executor,
    FailureReason,
    JobId,
    JobStatus,
    Outcome,
    ResultRef,
    job_store,
    result_store,
)


def _model() -> NetworkModel:
    return NetworkModel(name="n", framework="osemosys")


def test_satisfies_the_executor_protocol() -> None:
    assert isinstance(RemoteExecutor(), Executor)


def test_solve_without_a_transport_fails_cleanly() -> None:
    job_id = job_store().create()

    RemoteExecutor().solve(job_id, _model(), {})

    job = job_store().get(job_id)
    assert job is not None
    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.TRANSPORT_NOT_CONFIGURED


def test_solve_dispatches_and_returns_without_a_result() -> None:
    dispatched: list[tuple[JobId, str]] = []

    def dispatch(
        job_id: JobId, model: NetworkModel, framework: str, params: Mapping[str, object]
    ) -> None:
        dispatched.append((job_id, framework))

    job_id = job_store().create()
    RemoteExecutor(dispatch=dispatch).solve(job_id, _model(), {})

    # The job was handed to the transport, and is still pending — no result yet.
    assert dispatched == [(job_id, "osemosys")]
    job = job_store().get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUBMITTED


def test_inbound_events_drive_the_job_to_completion() -> None:
    # Simulate the remote service reporting back: started, then succeeded.
    job_id = job_store().create()
    RemoteExecutor(dispatch=lambda *a: None).solve(job_id, _model(), {})

    handle_started(job_id)
    assert job_store().get(job_id).status is JobStatus.RUNNING  # type: ignore[union-attr]

    ref = result_store().put({"objective": 12.0})
    handle_completion(job_id, Outcome.success(ref))

    job = job_store().get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED
    assert job.outcome is not None
    assert job.outcome.result_ref == ref


def test_result_ref_round_trips_through_the_result_store() -> None:
    job_id = job_store().create()
    RemoteExecutor(dispatch=lambda *a: None).solve(job_id, _model(), {})
    handle_completion(job_id, Outcome.success(ResultRef(key="results/remote")))

    job = job_store().get(job_id)
    assert job is not None
    assert job.outcome is not None
    assert job.outcome.result_ref == ResultRef(key="results/remote")
