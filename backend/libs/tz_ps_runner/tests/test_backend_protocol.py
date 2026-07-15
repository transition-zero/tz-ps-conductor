"""Phase 2: the SolverBackend port.

submit() is fire-and-forget: it takes a job id, the network, params, and a
completion sink, and its only obligation is to eventually call the sink with
(job_id, outcome). In v1 the local backend does that inline; a queue/cloud
backend would do it from a worker. is_provisioned() is a side-effect-free
readiness probe.
"""

from __future__ import annotations

from collections.abc import Mapping

from tz_ps_dw_models import NetworkModel
from tz_ps_runner import (
    CompletionSink,
    InMemoryJobStore,
    InMemoryResultStore,
    JobId,
    JobStatus,
    Outcome,
    SolverBackend,
    complete_job,
)


class FakeInlineBackend(SolverBackend):
    """A backend that 'solves' inline and reports success immediately."""

    def __init__(self, results: InMemoryResultStore) -> None:
        self._results = results
        self.provisioned = True

    def is_provisioned(self) -> bool:
        return self.provisioned

    def submit(
        self,
        job_id: JobId,
        model: NetworkModel,
        params: Mapping[str, object],
        on_complete: CompletionSink,
    ) -> None:
        ref = self._results.put({"solved": model.name})
        on_complete(job_id, Outcome.success(ref))


def test_fake_backend_satisfies_the_protocol() -> None:
    assert isinstance(FakeInlineBackend(InMemoryResultStore()), SolverBackend)


def test_submit_drives_completion_through_the_sink() -> None:
    jobs = InMemoryJobStore()
    results = InMemoryResultStore()
    backend = FakeInlineBackend(results)
    job_id = jobs.create()
    model = NetworkModel(name="net", framework="pypsa")

    # The sink is the seam: the backend calls it with (job_id, outcome); wiring
    # it to complete_job lands the outcome in the store.
    def sink(jid: JobId, outcome: Outcome) -> None:
        complete_job(jobs, jid, outcome)

    backend.submit(job_id, model, {}, sink)

    job = jobs.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED
    assert job.outcome is not None
    assert results.get(job.outcome.result_ref) == {"solved": "net"}  # type: ignore[arg-type]


def test_is_provisioned_is_side_effect_free() -> None:
    backend = FakeInlineBackend(InMemoryResultStore())

    assert backend.is_provisioned() is True
    assert backend.is_provisioned() is True
