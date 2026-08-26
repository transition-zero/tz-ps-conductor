"""``DbosExecutor`` implements the ``Executor`` port by enqueueing a DBOS workflow,
so an interrupted solve is re-run on relaunch. Durable *state* is a separate choice,
made by whichever ``RunStore`` the composition root supplies.

Job completion travels the runner's inbound seam (``mark_running`` /
``update_job_status``), the same path a webhook or queue consumer would use.
"""

from __future__ import annotations

from tz_ps_durable_runner.config import DurableConfig, RetryPolicy
from tz_ps_durable_runner.errors import PublishFailedError, SystemDatabaseMismatchError
from tz_ps_durable_runner.executor import DbosExecutor
from tz_ps_durable_runner.republish import Republished, republish_failed_stores
from tz_ps_durable_runner.runtime import (
    APPLICATION_VERSION,
    DurableRuntime,
    JobCompletion,
    launch,
    shutdown,
)
from tz_ps_durable_runner.storage import WORKFLOWS_DATABASE, workflows_url
from tz_ps_durable_runner.sweep import fail_stranded_jobs

__all__ = [
    "APPLICATION_VERSION",
    "WORKFLOWS_DATABASE",
    "DbosExecutor",
    "DurableConfig",
    "DurableRuntime",
    "JobCompletion",
    "RetryPolicy",
    "PublishFailedError",
    "Republished",
    "republish_failed_stores",
    "SystemDatabaseMismatchError",
    "launch",
    "fail_stranded_jobs",
    "shutdown",
    "workflows_url",
]
