"""Start-up reconciliation: get every pending job moving again, or fail it.

DBOS recovers a workflow only when its executor *and* application version match
the current process, so its recovery set is narrower than "jobs we still owe an
answer for". Rather than widen DBOS's guarantee — the version check exists to stop
it resuming a workflow whose checkpointed steps no longer match the code — we let
it refuse and fork a replacement ourselves.

Forking from step zero is what makes that safe: it copies the workflow's inputs
but none of its step checkpoints, so the replacement re-runs from the beginning
under the current code. Re-running a solve is already harmless, because the
inbound seam absorbs a duplicate completion (see JobStore.record_outcome).
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field

from dbos import DBOS, WorkflowStatus, WorkflowStatusString
from tz_ps_models import FailureReason, JobId, Outcome

from tz_ps_durable_runner.dispatch_log import DurableJobStore, PendingDispatch
from tz_ps_durable_runner.workflow import QUEUE_NAME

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


@dataclass
class Reconciliation:
    """What reconciliation did, so a caller can log or assert on it.

    Mutable: the pass fills it in as it walks the pending jobs.
    """

    redispatched: list[JobId] = field(default_factory=list)
    failed: list[JobId] = field(default_factory=list)


def reconcile_jobs(store: DurableJobStore) -> Reconciliation:
    """Fork a replacement workflow for every stalled job, or fail what cannot re-run."""
    result = Reconciliation()
    for pending in store.pending_dispatches():
        _reconcile_one(store, pending, result)
    if result.redispatched or result.failed:
        logger.warning(
            "reconciled pending jobs: re-dispatched %s, failed %s",
            result.redispatched,
            result.failed,
        )
    return result


def _reconcile_one(store: DurableJobStore, pending: PendingDispatch, into: Reconciliation) -> None:
    status = _status_of(pending)
    if status is None:
        # Never enqueued, or the system database was replaced: no inputs to fork from.
        _fail(store, pending.job_id, "no workflow exists to re-run it", into)
    elif _is_reachable(status):
        pass  # DBOS will recover it; its recovery runs on a background thread.
    elif status.status in _ABANDONED_STATUSES:
        _fail(store, pending.job_id, f"its workflow ended {status.status}", into)
    else:
        # Unreachable, or finished without recording an outcome. Either way we still
        # owe an answer, and the inputs to compute it are checkpointed.
        _redispatch(store, pending.job_id, status.workflow_id, into)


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


def _redispatch(
    store: DurableJobStore, job_id: JobId, workflow_id: str, into: Reconciliation
) -> None:
    handle = DBOS.fork_workflow(
        workflow_id,
        _FORK_FROM_THE_BEGINNING,
        application_version=DBOS.application_version,
        queue_name=QUEUE_NAME,
    )
    store.record_dispatch(job_id, handle.workflow_id)
    into.redispatched.append(job_id)


def _fail(store: DurableJobStore, job_id: JobId, reason: str, into: Reconciliation) -> None:
    # UNKNOWN rather than a bespoke reason: FailureReason is a closed vocabulary,
    # and it requires the detail that says what actually happened.
    store.record_outcome(
        job_id, Outcome.failure(FailureReason.UNKNOWN, detail=f"job {job_id}: {reason}")
    )
    into.failed.append(job_id)
