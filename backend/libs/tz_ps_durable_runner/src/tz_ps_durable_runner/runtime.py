"""The DBOS singleton: the workflow it runs and the lifecycle around it.

DBOS may be constructed only once per process and must be launched after every
workflow is registered, which makes it a process-wide resource rather than
something the composition root can hold an instance of.
"""

from __future__ import annotations

import threading
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Protocol

from dbos import DBOS, DBOSConfig, Queue
from tz_ps_models import JobId, NetworkModel

from tz_ps_durable_runner.errors import DurableRuntimeNotLaunchedError, SystemDatabaseMismatchError

APP_NAME = "tz-ps-composer"
QUEUE_NAME = "tz-ps-solve"

_SUFFIX_LENGTH = 8

# Constructed at import: DBOS listens only to queues registered before launch().
SOLVE_QUEUE = Queue(QUEUE_NAME)


class SolveWork(Protocol):
    """What the workflow body calls. ``LocalSolveWorker`` satisfies it structurally,
    which is how this package stays off tz_ps_runner."""

    def run(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None: ...


@dataclass(frozen=True)
class _Runtime:
    system_database_url: str
    work: SolveWork


_lock = threading.Lock()
# One slot, so "launched" and "which database" cannot disagree: ``_runtime is None``
# is what "not launched" means. A module-level slot because ``@DBOS.workflow()`` must
# decorate a module-level function, which cannot close over an injected collaborator.
_runtime: _Runtime | None = None


def launch(system_database_url: str, work: SolveWork) -> None:
    """Launch DBOS once, binding the worker its workflow calls.

    Rebinding on every call matters: rebuilding the composition root builds a fresh
    worker, and the workflow must reach that one, not the previous wiring's.
    """
    global _runtime
    with _lock:
        if _runtime is None:
            DBOS(config=_dbos_config(system_database_url))
            DBOS.launch()
        elif system_database_url != _runtime.system_database_url:
            # DBOS would go on checkpointing to the first database while its caller
            # reads job records from the second, and reconciliation would fail every
            # job it then could not find.
            raise SystemDatabaseMismatchError(_runtime.system_database_url, system_database_url)
        _runtime = _Runtime(system_database_url, work)


def shutdown() -> None:
    """Tear DBOS down so another instance can be constructed in this process."""
    global _runtime
    with _lock:
        if _runtime is None:
            return
        # Plain destroy: destroy_registry=True would drop run_solve's registration,
        # leaving a later launch() with nothing to recover interrupted work into.
        DBOS.destroy()
        _runtime = None


@DBOS.workflow()
def run_solve(job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
    runtime = _runtime
    if runtime is None:
        raise DurableRuntimeNotLaunchedError
    runtime.work.run(job_id, model, params)


def workflow_id_for(job_id: JobId) -> str:
    """A fresh workflow id that still names its job, so logs stay greppable.

    Deliberately *not* the job id. A job outlives the workflow carrying it: when DBOS
    can no longer reach that workflow, reconciliation forks a replacement under
    another id from here. Reusing the job id would also make a re-dispatch a no-op,
    since DBOS treats an assigned id as an idempotency key.
    """
    return f"{job_id}:{uuid.uuid4().hex[:_SUFFIX_LENGTH]}"


def _dbos_config(system_database_url: str) -> DBOSConfig:
    # application_version is left for DBOS to derive from its workflow sources. That
    # check stops it resuming a workflow whose checkpointed steps predate a code
    # change; reconciliation forks the workflows it consequently refuses.
    return {
        "name": APP_NAME,
        "system_database_url": system_database_url,
    }
