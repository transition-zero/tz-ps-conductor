"""``DbosExecutor`` implements the ``Executor`` port by enqueueing a DBOS workflow,
so an interrupted solve is re-run on relaunch. Durable *state* is a separate choice,
made by whichever ``JobStore`` the composition root supplies.

Job completion travels the runner's inbound seam (``mark_running`` /
``update_job_status``), the same path a webhook or queue consumer would use.
"""

from __future__ import annotations

from tz_ps_durable_runner.config import DurableConfig
from tz_ps_durable_runner.errors import SystemDatabaseMismatchError
from tz_ps_durable_runner.executor import DbosExecutor
from tz_ps_durable_runner.reconcile import JobCompletion, Reconciliation, reconcile_jobs
from tz_ps_durable_runner.runtime import SolveWork, launch, shutdown
from tz_ps_durable_runner.storage import WORKFLOWS_DATABASE, workflows_url

__all__ = [
    "WORKFLOWS_DATABASE",
    "DbosExecutor",
    "DurableConfig",
    "JobCompletion",
    "Reconciliation",
    "SolveWork",
    "SystemDatabaseMismatchError",
    "launch",
    "reconcile_jobs",
    "shutdown",
    "workflows_url",
]
