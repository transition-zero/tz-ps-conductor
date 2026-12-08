"""``DbosExecutor`` implements the ``Executor`` port by enqueueing a DBOS workflow,
so an interrupted solve is re-run on relaunch. Durable *state* is a separate choice,
made by whichever ``RunStore`` the composition root supplies.

Job completion travels the runner's inbound seam (``mark_running`` /
``record_outcome``), the same path a webhook or queue consumer would use.
"""

from __future__ import annotations

import logging

from tz_ps_durable_runner.config import DurableConfig, RetryPolicy
from tz_ps_durable_runner.errors import SystemDatabaseMismatchError
from tz_ps_durable_runner.executor import (
    DbosExecutor,
    DbosExportExecutor,
    DbosImportExecutor,
    DbosWorkflowRunExecutor,
    get_figures_backfill_result,
    get_measures_backfill_result,
    submit_figures_backfill,
    submit_measures_backfill,
)
from tz_ps_durable_runner.runtime import (
    APP_NAME,
    APPLICATION_VERSION,
    DurableRuntime,
    ExecutorMark,
    JobCompletion,
    start_durable_runtime,
    stop_durable_runtime,
)
from tz_ps_durable_runner.step_recorder import DbosStepRecorder
from tz_ps_durable_runner.storage import WORKFLOWS_DATABASE, build_workflows_url
from tz_ps_durable_runner.sweep import (
    discard_networks_of_cancelled_imports,
    mark_stranded_jobs_failed,
    submit_stranded_exports,
    submit_stranded_imports,
)

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = [
    "APPLICATION_VERSION",
    "APP_NAME",
    "DbosExecutor",
    "DbosExportExecutor",
    "DbosImportExecutor",
    "DbosStepRecorder",
    "DbosWorkflowRunExecutor",
    "DurableConfig",
    "DurableRuntime",
    "ExecutorMark",
    "JobCompletion",
    "RetryPolicy",
    "SystemDatabaseMismatchError",
    "WORKFLOWS_DATABASE",
    "build_workflows_url",
    "discard_networks_of_cancelled_imports",
    "get_figures_backfill_result",
    "get_measures_backfill_result",
    "mark_stranded_jobs_failed",
    "start_durable_runtime",
    "stop_durable_runtime",
    "submit_figures_backfill",
    "submit_measures_backfill",
    "submit_stranded_exports",
    "submit_stranded_imports",
]
