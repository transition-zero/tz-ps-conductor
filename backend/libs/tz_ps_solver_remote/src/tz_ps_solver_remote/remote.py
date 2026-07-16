"""The remote (event-firing) solver.

A framework-agnostic ``Solver`` adapter: instead of solving locally, its
``submit`` fires the job at an external service and returns. It pulls in no
framework runtime, so a cloud deployment installs this and never needs the pypsa
code. The actual solve happens elsewhere; the result comes back later as an
inbound event that calls the ambient ``update_job_status`` handler (see
``inbound``).

The transport is an injected ``Dispatch`` — how the job is put on the wire (HTTP
POST, pub/sub, queue). Left unconfigured, the solver reports the job as failed
with ``transport_not_configured`` rather than silently swallowing it; a real
deployment wires a dispatch in.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping

from tz_ps_dw_models import NetworkModel
from tz_ps_runner import FailureReason, JobId, Outcome, Solver, update_job_status

# Puts a job on the wire to the remote service: (job_id, network, framework,
# params). Returns once dispatched; it does NOT wait for or return a result — the
# outcome arrives later via an inbound event.
Dispatch = Callable[[JobId, NetworkModel, str, Mapping[str, object]], None]


class RemoteSolver(Solver):
    def __init__(self, dispatch: Dispatch | None = None) -> None:
        self._dispatch = dispatch

    def is_provisioned(self) -> bool:
        # "Provisioned" for a remote solver means a transport is wired, not that
        # any local runtime is installed.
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
        # Fire and forget: hand the job to the transport and return. The job
        # stays SUBMITTED until the remote service reports back via an inbound
        # event (see ``inbound``).
        self._dispatch(job_id, model, model.framework, params)
