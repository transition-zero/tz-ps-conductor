"""The DBOS singleton: the workflow it runs and the lifecycle around it.

DBOS may be constructed only once per process and must be launched after every
workflow is registered, which makes it a process-wide resource rather than
something the composition root can hold an instance of.
"""

from __future__ import annotations

import threading
from collections.abc import Mapping
from typing import Protocol

from dbos import DBOS, DBOSConfig, Queue
from tz_ps_models import JobId, NetworkModel

from tz_ps_durable_runner.errors import DurableRuntimeNotLaunchedError

APP_NAME = "tz-ps-composer"
QUEUE_NAME = "tz-ps-solve"

# Constructed at import: DBOS listens only to queues registered before launch().
SOLVE_QUEUE = Queue(QUEUE_NAME)


class SolveWork(Protocol):
    """What the workflow body calls. ``LocalSolveWorker`` satisfies it structurally,
    which is how this package stays off tz_ps_runner."""

    def run(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None: ...


_lock = threading.Lock()
_is_launched = False
# A module-level slot because ``@DBOS.workflow()`` must decorate a module-level
# function, which therefore cannot close over an injected collaborator.
_work: SolveWork | None = None


def launch(system_database_url: str, work: SolveWork) -> None:
    """Launch DBOS once, binding the worker its workflow calls.

    Rebinding on every call matters: rebuilding the composition root builds a fresh
    worker, and the workflow must reach that one, not the previous wiring's.
    """
    global _is_launched, _work
    with _lock:
        _work = work
        if _is_launched:
            return
        DBOS(config=_dbos_config(system_database_url))
        DBOS.launch()
        _is_launched = True


def shutdown() -> None:
    """Tear DBOS down so another instance can be constructed in this process."""
    global _is_launched
    with _lock:
        if not _is_launched:
            return
        # Plain destroy: destroy_registry=True would drop run_solve's registration,
        # leaving a later launch() with nothing to recover interrupted work into.
        DBOS.destroy()
        _is_launched = False


@DBOS.workflow()
def run_solve(job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
    if _work is None:
        raise DurableRuntimeNotLaunchedError
    _work.run(job_id, model, params)


def _dbos_config(system_database_url: str) -> DBOSConfig:
    # application_version is left for DBOS to derive from its workflow sources. That
    # check stops it resuming a workflow whose checkpointed steps predate a code
    # change; reconciliation forks the workflows it consequently refuses.
    return {
        "name": APP_NAME,
        "system_database_url": system_database_url,
    }
