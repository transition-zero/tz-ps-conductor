"""The remote (event-firing) solver — a framework-agnostic ``Solver`` adapter.

``submit`` fires the job at an external service (via an injected ``Dispatch``
transport) and returns; the result comes back later as an inbound event (see
``inbound``). Left unconfigured, it reports ``transport_not_configured`` rather
than silently swallowing the job.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping

from tz_ps_dw_models import NetworkModel
from tz_ps_runner import FailureReason, JobId, Outcome, Solver, update_job_status

# Puts a job on the wire: (job_id, network, framework, params); returns without a result.
Dispatch = Callable[[JobId, NetworkModel, str, Mapping[str, object]], None]


class RemoteSolver(Solver):
    def __init__(self, dispatch: Dispatch | None = None) -> None:
        self._dispatch = dispatch

    def is_provisioned(self) -> bool:
        # Provisioned means a transport is wired, not that a local runtime is installed.
        return self._dispatch is not None

    def submit(
        self,
        job_id: JobId,
        model: NetworkModel,
        params: Mapping[str, object],
    ) -> None:
        if self._dispatch is None:
            update_job_status(
                job_id,
                Outcome.failure(
                    FailureReason.TRANSPORT_NOT_CONFIGURED,
                    detail="remote solver has no dispatch; wire a transport to solve remotely",
                ),
            )
            return
        # Fire and forget; the job stays SUBMITTED until an inbound event reports back.
        self._dispatch(job_id, model, model.framework, params)
