"""The SolverBackend port and the complete_job inbound handler.

``SolverBackend.submit`` is fire-and-forget: its obligation is to *eventually*
call the completion sink with ``(job_id, outcome)``. How it runs — inline in v1,
or on a worker behind a queue/cloud/external solver later — is the adapter's
business, hidden behind this port.

``complete_job`` is the single inbound target every transport converges on. It
takes serializable primitives (a job id and an outcome), never a live object, so
the same call shape works whether it is invoked in-process or from a webhook /
queue consumer. It is idempotent via the JobStore's first-write-wins rule.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Protocol, runtime_checkable

from tz_ps_dw_models import NetworkModel

from tz_ps_runner.job_store import JobStore
from tz_ps_runner.types import JobId, Outcome

# The completion seam. A backend calls this with (job_id, outcome) when it
# finishes. In-process it is wired to complete_job bound to a store; a remote
# adapter reconstructs (job_id, outcome) and calls the same shape.
CompletionSink = Callable[[JobId, Outcome], None]


@runtime_checkable
class SolverBackend(Protocol):
    def is_provisioned(self) -> bool:
        """Whether the solver runtime is ready. Must be side-effect free."""
        ...

    def submit(
        self,
        job_id: JobId,
        model: NetworkModel,
        params: Mapping[str, object],
        on_complete: CompletionSink,
    ) -> None:
        """Accept work and return immediately.

        Obligation: eventually call ``on_complete(job_id, outcome)`` exactly with
        the terminal disposition of this job.
        """
        ...


def complete_job(store: JobStore, job_id: JobId, outcome: Outcome) -> None:
    """Record a job's terminal outcome in the store.

    The inbound seam for completions. Idempotent on redelivery (the store keeps
    the first terminal outcome); raises ``UnknownJobError`` for an unknown id.
    """
    store.record_outcome(job_id, outcome)
