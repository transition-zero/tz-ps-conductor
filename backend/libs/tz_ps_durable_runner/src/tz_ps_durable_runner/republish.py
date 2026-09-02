from __future__ import annotations

import logging
from dataclasses import dataclass

from dbos import DBOS, WorkflowStatus, WorkflowStatusString
from tz_ps_datawarehouse import DurableRunStore
from tz_ps_models import FailureReason

from tz_ps_durable_runner.runtime import APPLICATION_VERSION, PUBLISH_STEP, run_solve

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class Republished:
    job_id: str
    workflow_id: str
    """The fork's id, not the original's: a fork makes a new workflow."""


def republish_failed_stores(store: DurableRunStore) -> list[Republished]:
    """Do not drop either guard. Forking leaves the original ERROR, so without the store
    check each call forks the same runs again, and a fork that fails again is a second
    ERROR workflow for the same job — fork both and one run publishes twice."""
    forked: list[Republished] = []
    asked: set[str] = set()
    for status in _failed_workflows():
        job_id = _job_of(status)
        if job_id is None or job_id in asked or not _awaits_a_publish(store, job_id):
            continue
        republished = _republished(job_id, status)
        if republished is not None:
            asked.add(job_id)
            forked.append(republished)
    if forked:
        logger.info("asked %d run(s) to publish again", len(forked))
    return forked


def _failed_workflows() -> list[WorkflowStatus]:
    return DBOS.list_workflows(status=WorkflowStatusString.ERROR.value, name=run_solve.__qualname__)


def _republished(job_id: str, status: WorkflowStatus) -> Republished | None:
    step = _publish_step_of(status.workflow_id)
    if step is None:
        logger.warning("workflow %r never reached its publish step", status.workflow_id)
        return None
    handle = DBOS.fork_workflow(status.workflow_id, step, application_version=APPLICATION_VERSION)
    return Republished(job_id, handle.workflow_id)


def _job_of(status: WorkflowStatus) -> str | None:
    """Do not parse the job id out of the workflow id: it is there as a log prefix only."""
    recorded = status.input
    if recorded is None or not recorded.get("args"):
        return None
    return str(recorded["args"][0])


def _awaits_a_publish(store: DurableRunStore, job_id: str) -> bool:
    job = store.get_job(job_id)
    if job is None or job.outcome is None:
        return False
    return job.outcome.failure_reason is FailureReason.STORAGE_ERROR


def _publish_step_of(workflow_id: str) -> int | None:
    """Do not replace this with a fixed step position: a job that retried the solve has
    more recorded steps before the publish."""
    for step in DBOS.list_workflow_steps(workflow_id):
        if step["function_name"].endswith(PUBLISH_STEP):
            return int(step["function_id"])
    return None
