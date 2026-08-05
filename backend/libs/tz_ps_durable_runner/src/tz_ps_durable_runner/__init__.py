"""Durable adapters for the runner's outbound seams.

``DbosExecutor`` implements the ``Executor`` port by enqueueing a DBOS workflow,
so an interrupted solve is re-run on relaunch. Durable *state* is a separate
choice, made by whichever ``JobStore`` the composition root supplies from
tz_ps_datawarehouse.

Job completion travels the runner's inbound seam (``mark_running`` /
``update_job_status``), the same path a webhook or queue consumer would use.
"""

from __future__ import annotations

from tz_ps_durable_runner.errors import SystemDatabaseMismatchError
from tz_ps_durable_runner.executor import DbosExecutor
from tz_ps_durable_runner.reconcile import JobCompletion, Reconciliation, reconcile_jobs
from tz_ps_durable_runner.runtime import SolveWork, launch, shutdown

# DurableRuntimeNotLaunchedError is absent on purpose: only run_solve can raise it,
# and nothing outside this package can reach run_solve to cause it.
__all__ = [
    "DbosExecutor",
    "JobCompletion",
    "Reconciliation",
    "SolveWork",
    "SystemDatabaseMismatchError",
    "launch",
    "reconcile_jobs",
    "shutdown",
]
