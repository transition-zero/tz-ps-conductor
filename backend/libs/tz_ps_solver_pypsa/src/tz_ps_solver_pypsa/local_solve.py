"""The in-process PyPSA solver — an outbound ``Solver`` adapter that solves locally.

``submit`` fires the solve off the caller's thread and returns; the background
work marks the job RUNNING and reports the outcome via ``update_job_status``.
Being a daemon thread, an in-flight solve is abandoned if the process exits — the
accepted trade-off for a dependency-free, in-process solver.

v1 lands the seam (non-blocking submit, provisioning, clean failure) but not the
convert-to-``pypsa.Network`` + optimise itself, which needs pypsa as a runtime
dependency and a dedicated converter (tracked separately).
"""

from __future__ import annotations

import importlib.util
import threading
from collections.abc import Callable, Mapping

from tz_ps_dw_models import NetworkModel
from tz_ps_runner import (
    FailureReason,
    JobId,
    Outcome,
    Solver,
    mark_running,
    update_job_status,
)

# How the solve runs off the caller's thread; injectable for tests, defaults to a
# daemon thread.
Spawn = Callable[[Callable[[], None]], None]


def _thread_spawn(work: Callable[[], None]) -> None:
    threading.Thread(target=work, daemon=True).start()


def _pypsa_is_importable() -> bool:
    """Whether the pypsa runtime can be imported. Side-effect free."""
    return importlib.util.find_spec("pypsa") is not None


class LocalPyPSASolver(Solver):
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
                    FailureReason.SOLVER_NOT_PROVISIONED,
                    detail="pypsa is not installed; install the pypsa runtime to solve",
                ),
            )
            return
        self._spawn(lambda: self._run(job_id, model, params))

    def _run(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        # Runs on the spawned thread; a raise here would vanish, so record every failure.
        try:
            mark_running(job_id)
            outcome = _run_pypsa(model, params)
        except Exception as exc:
            outcome = Outcome.failure(
                FailureReason.SOLVER_ERROR, detail=f"{type(exc).__name__}: {exc}"
            )
        update_job_status(job_id, outcome)


def _run_pypsa(model: NetworkModel, params: Mapping[str, object]) -> Outcome:
    """Convert the network to pypsa, optimise, return the outcome — not implemented yet.

    Needs pypsa as a runtime dependency and a ``NetworkModel`` -> ``pypsa.Network``
    converter; raising keeps the gap honest rather than faking a solution.
    """
    raise NotImplementedError(
        "NetworkModel -> pypsa.Network conversion and optimize is not implemented yet"
    )
