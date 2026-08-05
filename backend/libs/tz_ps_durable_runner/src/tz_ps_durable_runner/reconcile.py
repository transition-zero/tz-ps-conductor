"""Start-up reconciliation: get every pending job moving again, or fail it.

DBOS recovers a workflow only when its executor *and* application version match
the current process, so its recovery set is narrower than "jobs we still owe an
answer for".

Forking from step zero copies the workflow's inputs but none of its step
checkpoints, so the replacement re-runs from the beginning under the current
code. Re-running a solve is harmless because the inbound seam absorbs a duplicate
completion (see JobStore.record_outcome).
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from enum import Enum
from typing import Protocol

from dbos import DBOS, SetWorkflowID, WorkflowStatus, WorkflowStatusString
from tz_ps_datawarehouse import DurableJobStore, PendingDispatch
from tz_ps_models import FailureReason, JobId, Outcome, RecordResult

from tz_ps_durable_runner.runtime import QUEUE_NAME, workflow_id_for

logger = logging.getLogger(__name__)

# DBOS still intends to run these, given a matching executor and version.
_LIVE_STATUSES = frozenset(
    {
        WorkflowStatusString.ENQUEUED.value,
        WorkflowStatusString.PENDING.value,
        WorkflowStatusString.DELAYED.value,
    }
)

# Endings a fork must not launder: CANCELLED was somebody's decision, and the
# other two mean the workflow ran and failed, so re-running it invites a loop.
_ABANDONED_STATUSES = frozenset(
    {
        WorkflowStatusString.ERROR.value,
        WorkflowStatusString.CANCELLED.value,
        WorkflowStatusString.MAX_RECOVERY_ATTEMPTS_EXCEEDED.value,
    }
)

_FORK_FROM_THE_BEGINNING = 0


class JobCompletion(Protocol):
    """The runner's inbound completion seam. ``Runner`` satisfies it structurally,
    which is how this package stays off tz_ps_runner. An implementer must apply the
    outcome *and* release whatever is waiting on it."""

    def update_job_status(self, job_id: JobId, outcome: Outcome) -> RecordResult: ...


class _Verdict(Enum):
    LEFT_ALONE = "left_alone"
    REDISPATCHED = "redispatched"
    FAILED = "failed"


@dataclass(frozen=True)
class Reconciliation:
    redispatched: list[JobId] = field(default_factory=list)
    failed: list[JobId] = field(default_factory=list)


def reconcile_jobs(store: DurableJobStore, completion: JobCompletion) -> Reconciliation:
    """Fork a replacement workflow for every stalled job, or fail what cannot re-run."""
    verdicts = [
        (pending.job_id, _reconcile_one(store, pending, completion))
        for pending in store.pending_dispatches()
    ]
    result = Reconciliation(
        redispatched=[job_id for job_id, verdict in verdicts if verdict is _Verdict.REDISPATCHED],
        failed=[job_id for job_id, verdict in verdicts if verdict is _Verdict.FAILED],
    )
    if result.redispatched or result.failed:
        logger.warning(
            "reconciled pending jobs: re-dispatched %s, failed %s",
            result.redispatched,
            result.failed,
        )
    return result


def _reconcile_one(
    store: DurableJobStore, pending: PendingDispatch, completion: JobCompletion
) -> _Verdict:
    if _has_finished(store, pending.job_id):
        # pending_dispatches() is a snapshot and DBOS's own recovery thread is already
        # running, so a job can reach its outcome between the two; without this re-read
        # it would be forked and the whole solve re-run for nothing.
        return _Verdict.LEFT_ALONE
    status = _status_of(pending)
    if status is None:
        return _fail(completion, pending.job_id, _never_dispatched(pending.job_id))
    if status.status in _ABANDONED_STATUSES:
        return _fail(completion, pending.job_id, _abandoned(pending.job_id, status.status))
    if _is_reachable(status):
        # DBOS will recover it; its recovery runs on a background thread.
        return _Verdict.LEFT_ALONE
    return _redispatch(store, pending.job_id, status.workflow_id)


def _has_finished(store: DurableJobStore, job_id: JobId) -> bool:
    job = store.get(job_id)
    return job is not None and job.outcome is not None


def _status_of(pending: PendingDispatch) -> WorkflowStatus | None:
    if pending.workflow_id is None:
        return None
    return DBOS.get_workflow_status(pending.workflow_id)


def _is_reachable(status: WorkflowStatus) -> bool:
    """Whether DBOS's own recovery will pick this workflow up.

    Mirrors the predicate DBOS filters on — executor id *and* application version.
    Checking one half silently strands jobs whenever the other changes, and
    executor_id does change: DBOS derives it from DBOS__VMID, or generates a fresh
    one per process when a Conductor key is configured.
    """
    return (
        status.status in _LIVE_STATUSES
        and status.app_version == DBOS.application_version
        and status.executor_id == DBOS.executor_id
    )


def _redispatch(store: DurableJobStore, job_id: JobId, workflow_id: str) -> _Verdict:
    forked_id = workflow_id_for(job_id)
    # Recorded before the fork exists, as DurableJobStore.record_dispatch requires: taking
    # DBOS's own id afterwards means a crash in between leaves a live fork the store
    # cannot name, and every later start-up forks another one alongside it.
    store.record_dispatch(job_id, forked_id)
    with SetWorkflowID(forked_id):
        DBOS.fork_workflow(
            workflow_id,
            _FORK_FROM_THE_BEGINNING,
            application_version=DBOS.application_version,
            queue_name=QUEUE_NAME,
        )
    return _Verdict.REDISPATCHED


def _fail(completion: JobCompletion, job_id: JobId, outcome: Outcome) -> _Verdict:
    completion.update_job_status(job_id, outcome)
    return _Verdict.FAILED


def _never_dispatched(job_id: JobId) -> Outcome:
    # Never enqueued, or the system database was replaced: no inputs to fork from, and
    # the same reason Runner.solve records when an executor refuses the work outright.
    return Outcome.failure(
        FailureReason.DISPATCH_ERROR, detail=f"job {job_id}: no workflow exists to re-run it"
    )


def _abandoned(job_id: JobId, status: str) -> Outcome:
    # UNKNOWN, not SOLVER_ERROR: the workflow ran, but its DBOS ending does not say
    # whether the solver failed or somebody cancelled it. UNKNOWN requires the detail.
    return Outcome.failure(
        FailureReason.UNKNOWN, detail=f"job {job_id}: its workflow ended {status}"
    )
