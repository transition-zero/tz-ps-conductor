"""The Solver outbound (driven) port.

What the runner needs from the world to solve a network. ``submit`` is
fire-and-forget and carries *nothing* about completion — how a job's result comes
back is a deployment concern this call knows nothing about. In-process the local
solver reports completion by calling the ambient ``update_job_status`` handler
itself; a remote worker or an inbound event adapter calls the same handler from
wherever it runs. Either way the boundary is crossed as ``(job_id, outcome)``
primitives, never a live callback handed in here.

Adapters implementing this port: ``tz_ps_pypsa.local_solve.LocalPyPSASolver``
(in-process), and later a queue/cloud/external solver.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Protocol, runtime_checkable

from tz_ps_dw_models import NetworkModel

from tz_ps_runner.domain.types import JobId, Outcome

# The type of the completion handler: given (job_id, outcome), record it. The
# ambient ``update_job_status`` has this shape; a remote adapter reconstructs
# (job_id, outcome) from its event and calls something of this same shape.
CompletionSink = Callable[[JobId, Outcome], None]


@runtime_checkable
class Solver(Protocol):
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
        solver itself if it runs in-process, or by a worker / inbound event
        adapter if it runs elsewhere. This call carries no completion path.
        """
        ...
