"""The SolverBackend port and the complete_job store-writer.

``SolverBackend.submit`` is fire-and-forget: it accepts work and returns. It
carries *nothing* about completion — how a job's result comes back is a
deployment concern this call knows nothing about. In-process the local backend
reports completion by calling the ambient ``update_job_status`` handler itself; a
remote worker or an inbound event adapter calls the same handler from wherever it
runs. Either way the boundary is crossed as ``(job_id, outcome)`` primitives,
never a live callback handed in here.

``complete_job`` is the pure store-writer behind that handler: given a store, a
job id, and an outcome, it records the outcome. It is idempotent via the
JobStore's first-write-wins rule. Callers normally use the ambient
``update_job_status`` (see ``service``) rather than this directly.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Protocol, runtime_checkable

from tz_ps_dw_models import NetworkModel

from tz_ps_runner.job_store import JobStore
from tz_ps_runner.types import JobId, Outcome

# The type of the completion handler: given (job_id, outcome), record it. The
# ambient ``update_job_status`` has this shape; a remote adapter reconstructs
# (job_id, outcome) from its event and calls something of this same shape.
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
    ) -> None:
        """Accept work and return immediately. Fire-and-forget.

        The result is delivered out-of-band by calling the ambient
        ``update_job_status`` handler with ``(job_id, outcome)`` — done by this
        backend itself if it runs in-process, or by a worker / inbound event
        adapter if it runs elsewhere. This call carries no completion path.
        """
        ...


def complete_job(store: JobStore, job_id: JobId, outcome: Outcome) -> None:
    """Record a job's terminal outcome in a specific store.

    The pure store-writer behind ``update_job_status``. Idempotent on redelivery
    (the store keeps the first terminal outcome); raises ``UnknownJobError`` for
    an unknown id.
    """
    store.record_outcome(job_id, outcome)
