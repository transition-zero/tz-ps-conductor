"""The local PyPSA solver backend.

This is the framework adapter side of the solve seam: a ``SolverBackend`` that,
when the pypsa runtime is present, would convert the domain ``NetworkModel`` into
a ``pypsa.Network``, optimise it, and report the outcome. v1 lands the seam —
registration, provisioning, and a clean unprovisioned failure — but not the
conversion itself, which needs pypsa as a runtime dependency and a dedicated
converter (tracked separately).

Execution is inline: ``submit`` runs the work and calls ``on_complete`` before
returning, so in v1 the job is already terminal when ``Network.solve()`` returns.
The seam is identical to the one an hours-long remote backend would use — only
the executor behind it changes.
"""

from __future__ import annotations

import importlib.util
from collections.abc import Mapping

from tz_ps_dw_models import NetworkModel
from tz_ps_runner import CompletionSink, JobId, Outcome, SolverBackend


def _pypsa_is_importable() -> bool:
    """Whether the pypsa runtime can be imported. Side-effect free."""
    return importlib.util.find_spec("pypsa") is not None


class LocalPyPSABackend(SolverBackend):
    """Solve a PyPSA network in-process."""

    def is_provisioned(self) -> bool:
        return _pypsa_is_importable()

    def submit(
        self,
        job_id: JobId,
        model: NetworkModel,
        params: Mapping[str, object],
        on_complete: CompletionSink,
    ) -> None:
        if not self.is_provisioned():
            on_complete(
                job_id,
                Outcome.failure(
                    "solver_not_provisioned",
                    detail="pypsa is not installed; install the pypsa runtime to solve",
                ),
            )
            return
        _run_pypsa(model, params)  # raises NotImplementedError — the marked gap


def _run_pypsa(model: NetworkModel, params: Mapping[str, object]) -> Outcome:
    """Convert the network to pypsa, optimise, and return the outcome.

    Not implemented yet: needs pypsa as a runtime dependency and a
    ``NetworkModel`` -> ``pypsa.Network`` converter + result extraction. Raising
    keeps the gap honest rather than silently returning a fake solution.
    """
    raise NotImplementedError(
        "NetworkModel -> pypsa.Network conversion and optimize is not implemented yet"
    )
