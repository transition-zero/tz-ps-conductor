"""The Solver outbound (driven) port.

``submit`` is fire-and-forget and carries nothing about completion: the result is
delivered out-of-band via the ambient ``update_job_status`` handler, called by the
solver itself (in-process) or by a worker / inbound adapter (remote).
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Protocol, runtime_checkable

from tz_ps_dw_models import NetworkModel

from tz_ps_runner.domain.types import JobId, Outcome

# Completion handler shape: given (job_id, outcome), record it.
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
        """Accept work and return immediately; the result is delivered out-of-band."""
        ...
