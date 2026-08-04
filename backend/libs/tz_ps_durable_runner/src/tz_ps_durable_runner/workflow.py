"""The DBOS workflow that runs a solve, and the seam it calls back into.

The body is deliberately one call. It reports completion through the runner's
inbound seam exactly as the thread executor does, so a future Kubernetes or
pub/sub dispatcher changes only who calls that seam, never the mechanism — and
DBOS re-running the workflow after a crash simply redelivers a completion, which
``record_outcome`` already absorbs as a DUPLICATE.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Protocol

from dbos import DBOS, Queue
from tz_ps_models import JobId, NetworkModel

from tz_ps_durable_runner.errors import DurableRuntimeNotLaunchedError

QUEUE_NAME = "tz-ps-solve"

# Constructed at import: DBOS listens only to queues registered before launch().
SOLVE_QUEUE = Queue(QUEUE_NAME)


class SolveWork(Protocol):
    """What the workflow body calls. ``LocalSolveWorker`` satisfies it structurally,
    which is how this package stays off tz_ps_runner."""

    def run(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None: ...


_work: SolveWork | None = None


def bind_solve_work(work: SolveWork) -> None:
    """Bind the worker the workflow resolves at call time.

    A module-level slot because ``@DBOS.workflow()`` must decorate a module-level
    function, which therefore cannot close over an injected collaborator.
    """
    global _work
    _work = work


def _resolve_work() -> SolveWork:
    if _work is None:
        raise DurableRuntimeNotLaunchedError
    return _work


@DBOS.workflow()
def run_solve(job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
    _resolve_work().run(job_id, model, params)
