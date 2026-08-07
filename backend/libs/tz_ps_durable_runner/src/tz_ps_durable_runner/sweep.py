"""DBOS recovers a workflow only when its executor id and application version match
the current process, so bumping the pinned version leaves in-flight jobs with nothing
that will ever answer them. This sweep fails those and nothing else.
"""

from __future__ import annotations

import logging

from dbos import DBOS, WorkflowStatus, WorkflowStatusString
from tz_ps_datawarehouse import DurableJobStore, PendingDispatch
from tz_ps_models import FailureReason, JobId, Outcome

from tz_ps_durable_runner.runtime import JobCompletion

logger = logging.getLogger(__name__)

_LIVE_STATUSES = frozenset(
    {
        WorkflowStatusString.ENQUEUED.value,
        WorkflowStatusString.PENDING.value,
        WorkflowStatusString.DELAYED.value,
    }
)


def fail_stranded_jobs(store: DurableJobStore, completion: JobCompletion) -> list[JobId]:
    stranded = [
        pending.job_id for pending in store.pending_dispatches() if _is_stranded(store, pending)
    ]
    for job_id in stranded:
        completion.update_job_status(job_id, _stranded_outcome(job_id))
    if stranded:
        logger.warning("failed %d stranded jobs: %s", len(stranded), stranded)
    return stranded


def _is_stranded(store: DurableJobStore, pending: PendingDispatch) -> bool:
    if _has_finished(store, pending.job_id):
        # pending_dispatches() is a snapshot and DBOS's recovery thread is already
        # running, so a job can reach its outcome between the two.
        return False
    if pending.workflow_id is None:
        return True
    status = DBOS.get_workflow_status(pending.workflow_id)
    return status is None or not _is_recoverable(status)


def _has_finished(store: DurableJobStore, job_id: JobId) -> bool:
    job = store.get(job_id)
    return job is not None and job.outcome is not None


def _is_recoverable(status: WorkflowStatus) -> bool:
    """Mirrors the predicate DBOS filters on — executor id *and* application version."""
    return (
        status.status in _LIVE_STATUSES
        and status.app_version == DBOS.application_version
        and status.executor_id == DBOS.executor_id
    )


def _stranded_outcome(job_id: JobId) -> Outcome:
    return Outcome.failure(
        FailureReason.DISPATCH_ERROR, detail=f"job {job_id}: no workflow will run it"
    )
