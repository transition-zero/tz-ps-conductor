"""The DBOS singleton's lifecycle.

DBOS may be constructed only once per process and must be launched after every
workflow is registered, which makes it a process-wide resource rather than
something the composition root can hold an instance of.
"""

from __future__ import annotations

import threading

from dbos import DBOS, DBOSConfig

from tz_ps_durable_runner.config import APP_NAME
from tz_ps_durable_runner.workflow import SolveWork, bind_solve_work

_lock = threading.Lock()
_is_launched = False


def launch(system_database_url: str, work: SolveWork) -> None:
    """Launch DBOS once, binding the worker its workflow calls.

    Rebinding on every call matters: rebuilding the composition root builds a fresh
    worker, and the workflow must reach that one, not the previous wiring's.
    """
    global _is_launched
    with _lock:
        bind_solve_work(work)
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


def _dbos_config(system_database_url: str) -> DBOSConfig:
    # application_version is left for DBOS to derive from its workflow sources. That
    # check stops it resuming a workflow whose checkpointed steps predate a code
    # change; reconciliation forks the workflows it consequently refuses, rather
    # than pinning the version to suppress it.
    return {
        "name": APP_NAME,
        "system_database_url": system_database_url,
    }
