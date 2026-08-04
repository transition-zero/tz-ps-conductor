"""Durable adapters for the runner's outbound seams.

``DbosExecutor`` implements the ``Executor`` port by enqueueing a DBOS workflow,
so an interrupted solve is re-run on relaunch. Durable *state* is a separate
choice, made by whichever ``JobStore`` the composition root supplies from
tz_ps_datawarehouse. Neither replaces the runner — the composition root wires
them into one.

Job completion still travels the runner's inbound seam (``mark_running`` /
``update_job_status``), the same path a webhook or queue consumer would use.
"""

from __future__ import annotations

from tz_ps_durable_runner.dispatch_log import DispatchLog, DurableJobStore, PendingDispatch
from tz_ps_durable_runner.errors import DurableRuntimeNotLaunchedError
from tz_ps_durable_runner.executor import DbosExecutor
from tz_ps_durable_runner.reconcile import Reconciliation, reconcile_jobs
from tz_ps_durable_runner.runtime import launch, shutdown
from tz_ps_durable_runner.workflow import SolveWork

__all__ = [
    "DbosExecutor",
    "DispatchLog",
    "DurableJobStore",
    "DurableRuntimeNotLaunchedError",
    "PendingDispatch",
    "Reconciliation",
    "SolveWork",
    "launch",
    "reconcile_jobs",
    "shutdown",
]
