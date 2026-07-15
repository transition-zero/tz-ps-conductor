"""Phase 2 (revised): the SolverBackend port.

submit() is fire-and-forget and carries nothing about completion: it takes a job
id, the network, and params, and returns. The backend reports its result by
calling the ambient ``update_job_status`` handler itself (in-process) — the same
handler an inbound event adapter would call from another process. is_provisioned()
is a side-effect-free readiness probe.
"""

from __future__ import annotations

from collections.abc import Mapping

from tz_ps_dw_models import NetworkModel
from tz_ps_runner import (
    JobId,
    JobStatus,
    Outcome,
    SolverBackend,
    job_store,
    result_store,
    update_job_status,
)


class FakeInlineBackend(SolverBackend):
    """A backend that 'solves' inline and reports success immediately."""

    def __init__(self) -> None:
        self.provisioned = True

    def is_provisioned(self) -> bool:
        return self.provisioned

    def submit(
        self,
        job_id: JobId,
        model: NetworkModel,
        params: Mapping[str, object],
    ) -> None:
        # Produce + stash the artifact, then report completion through the one
        # handler — never by writing the job store directly.
        ref = result_store().put({"solved": model.name})
        update_job_status(job_id, Outcome.success(ref))


def test_fake_backend_satisfies_the_protocol() -> None:
    assert isinstance(FakeInlineBackend(), SolverBackend)


def test_submit_reports_completion_through_the_handler() -> None:
    backend = FakeInlineBackend()
    job_id = job_store().create()
    model = NetworkModel(name="net", framework="pypsa")

    backend.submit(job_id, model, {})

    job = job_store().get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED
    assert job.outcome is not None
    assert result_store().get(job.outcome.result_ref) == {"solved": "net"}  # type: ignore[arg-type]


def test_is_provisioned_is_side_effect_free() -> None:
    backend = FakeInlineBackend()

    assert backend.is_provisioned() is True
    assert backend.is_provisioned() is True
