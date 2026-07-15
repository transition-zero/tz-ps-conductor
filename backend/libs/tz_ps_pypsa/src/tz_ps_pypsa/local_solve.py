"""The local PyPSA solver backend.

This is the framework adapter side of the solve seam: a ``SolverBackend`` that,
when the pypsa runtime is present, would convert the domain ``NetworkModel`` into
a ``pypsa.Network``, optimise it, and report the outcome. v1 lands the seam —
registration, provisioning, and a clean unprovisioned failure — but not the
conversion itself, which needs pypsa as a runtime dependency and a dedicated
converter (tracked separately).

Execution is inline: ``submit`` runs the work and reports the outcome through the
ambient ``update_job_status`` handler before returning, so in v1 the job is
already terminal when ``Network.solve()`` returns. The seam is identical to the
one an hours-long remote backend would use — only the executor behind it, and who
calls ``update_job_status``, changes.
"""

from __future__ import annotations

import importlib.util
import threading
from collections.abc import Callable, Mapping

from tz_ps_dw_models import NetworkModel
from tz_ps_runner import (
    JobId,
    Outcome,
    SolverBackend,
    mark_running,
    update_job_status,
)

# How the backend runs the solve off the caller's thread. Injectable so tests can
# run it inline or defer it; the default fires a background daemon thread.
Spawn = Callable[[Callable[[], None]], None]


def _thread_spawn(work: Callable[[], None]) -> None:
    threading.Thread(target=work, daemon=True).start()


def _pypsa_is_importable() -> bool:
    """Whether the pypsa runtime can be imported. Side-effect free."""
    return importlib.util.find_spec("pypsa") is not None


class LocalPyPSABackend(SolverBackend):
    """Solve a PyPSA network in-process, off the caller's thread.

    ``submit`` fires the solve via ``spawn`` and returns immediately — so a slow
    PyPSA run does not block the caller. The background work marks the job
    RUNNING, solves, and reports the outcome through the ambient
    ``update_job_status`` handler — the same handler an inbound event adapter
    would call for a remote solve. Nothing about completion is handed to
    ``submit``.

    Being a daemon thread, an in-flight solve is abandoned if the process exits;
    that is the accepted trade-off for a dependency-free, in-process v1. Durable
    execution arrives with the queue/cloud backend behind this same seam.
    """

    def __init__(self, spawn: Spawn = _thread_spawn) -> None:
        self._spawn = spawn

    def is_provisioned(self) -> bool:
        return _pypsa_is_importable()

    def submit(
        self,
        job_id: JobId,
        model: NetworkModel,
        params: Mapping[str, object],
    ) -> None:
        if not self.is_provisioned():
            # A pre-check failure, not a solve — complete it synchronously.
            update_job_status(
                job_id,
                Outcome.failure(
                    "solver_not_provisioned",
                    detail="pypsa is not installed; install the pypsa runtime to solve",
                ),
            )
            return
        self._spawn(lambda: self._run(job_id, model, params))

    def _run(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        # Runs on the spawned thread. A raise here would vanish, so every failure
        # is turned into a recorded outcome.
        try:
            mark_running(job_id)
            outcome = _run_pypsa(model, params)
        except Exception as exc:
            outcome = Outcome.failure("solver_error", detail=f"{type(exc).__name__}: {exc}")
        update_job_status(job_id, outcome)


def _run_pypsa(model: NetworkModel, params: Mapping[str, object]) -> Outcome:
    """Convert the network to pypsa, optimise, and return the outcome.

    Not implemented yet: needs pypsa as a runtime dependency and a
    ``NetworkModel`` -> ``pypsa.Network`` converter + result extraction. Raising
    keeps the gap honest rather than silently returning a fake solution.
    """
    raise NotImplementedError(
        "NetworkModel -> pypsa.Network conversion and optimize is not implemented yet"
    )
