"""The remote solver: fire-and-forget dispatch + inbound completion.

Discovery registers it as the default solver (any framework without a specific
one). submit fires the job at the transport and returns without a result; the
outcome arrives later when the remote service calls the inbound handler.
"""

from __future__ import annotations

from collections.abc import Mapping

from tz_ps_dw_models import NetworkModel
from tz_ps_runner import (
    FailureReason,
    JobId,
    JobStatus,
    Outcome,
    ResultRef,
    discover_solvers,
    get_solver,
    job_store,
    result_store,
)
from tz_ps_solver_remote import handle_completion, handle_started
from tz_ps_solver_remote.remote import RemoteSolver


def _model() -> NetworkModel:
    return NetworkModel(name="n", framework="osemosys")


def test_discovery_registers_remote_as_the_default_solver() -> None:
    discover_solvers()

    # No specific solver for this framework -> the default (remote) answers.
    assert isinstance(get_solver("any-framework"), RemoteSolver)


def test_submit_without_a_transport_fails_cleanly() -> None:
    job_id = job_store().create()

    RemoteSolver().submit(job_id, _model(), {})

    job = job_store().get(job_id)
    assert job is not None
    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.TRANSPORT_NOT_CONFIGURED


def test_submit_dispatches_and_returns_without_a_result() -> None:
    dispatched: list[tuple[JobId, str]] = []

    def dispatch(
        job_id: JobId, model: NetworkModel, framework: str, params: Mapping[str, object]
    ) -> None:
        dispatched.append((job_id, framework))

    solver = RemoteSolver(dispatch=dispatch)
    assert solver.is_provisioned() is True
    job_id = job_store().create()

    solver.submit(job_id, _model(), {})

    # The job was handed to the transport, and is still pending — no result yet.
    assert dispatched == [(job_id, "osemosys")]
    job = job_store().get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUBMITTED


def test_inbound_events_drive_the_job_to_completion() -> None:
    # Simulate the remote service reporting back: started, then succeeded.
    dispatched: list[JobId] = []
    solver = RemoteSolver(dispatch=lambda jid, m, f, p: dispatched.append(jid))
    job_id = job_store().create()
    solver.submit(job_id, _model(), {})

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
    RemoteSolver(dispatch=lambda *a: None).submit(job_id, _model(), {})
    handle_completion(job_id, Outcome.success(ResultRef(key="results/remote")))

    job = job_store().get(job_id)
    assert job is not None
    assert job.outcome is not None
    assert job.outcome.result_ref == ResultRef(key="results/remote")
