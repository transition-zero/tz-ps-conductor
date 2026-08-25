"""Publishing results a solve already computed, without solving again.

A publish that failed for the last time leaves its handover on disk and its workflow in
ERROR. Once the reason is fixed, forking each workflow from its publish step reuses the
recorded solve: the expensive step reads its checkpoint instead of running.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass

from dbos import DBOS, WorkflowStatus, WorkflowStatusString
from tz_ps_datawarehouse import DurableRunStore
from tz_ps_models import FailureReason, JobId

from tz_ps_durable_runner.runtime import APPLICATION_VERSION, PUBLISH_STEP, run_solve

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class Republished:
    job_id: JobId
    workflow_id: str
    """The fork, not the original: a fork makes a new workflow and the original keeps
    its ERROR status for ever."""


def republish_failed_stores(store: DurableRunStore) -> list[Republished]:
    """Fork every workflow whose publish failed, from the step that failed.

    The store is the guard, not the ERROR list: the original workflow stays ERROR
    however often it is forked, so a second call would repeat the same runs. A job whose
    outcome is no longer ``STORAGE_ERROR`` has been published and is left alone.
    """
    forked = [
        republished
        for status in _failed_workflows()
        if (republished := _republished(store, status)) is not None
    ]
    if forked:
        logger.info("asked %d run(s) to publish again", len(forked))
    return forked


def _failed_workflows() -> list[WorkflowStatus]:
    return DBOS.list_workflows(status=WorkflowStatusString.ERROR.value, name=run_solve.__qualname__)


def _republished(store: DurableRunStore, status: WorkflowStatus) -> Republished | None:
    job_id = _job_of(status)
    if job_id is None or not _awaits_a_publish(store, job_id):
        return None
    step = _publish_step_of(status.workflow_id)
    if step is None:
        logger.warning("workflow %r never reached its publish step", status.workflow_id)
        return None
    handle = DBOS.fork_workflow(status.workflow_id, step, application_version=APPLICATION_VERSION)
    return Republished(job_id, handle.workflow_id)


def _job_of(status: WorkflowStatus) -> JobId | None:
    """The job the workflow was enqueued for, read off its recorded arguments rather
    than parsed out of the workflow id, which only carries it as a prefix for logs."""
    recorded = status.input
    if recorded is None or not recorded.get("args"):
        return None
    return JobId(str(recorded["args"][0]))


def _awaits_a_publish(store: DurableRunStore, job_id: JobId) -> bool:
    job = store.get_job(job_id)
    if job is None or job.outcome is None:
        return False
    return job.outcome.failure_reason is FailureReason.STORAGE_ERROR


def _publish_step_of(workflow_id: str) -> int | None:
    """Found by name, never by a fixed position: a job that retried the solve has more
    recorded steps before the publish."""
    for step in DBOS.list_workflow_steps(workflow_id):
        if step["function_name"].endswith(PUBLISH_STEP):
            return int(step["function_id"])
    return None
