"""DBOS recovers a workflow only when its application version matches the current
process, so bumping the pinned version leaves in-flight jobs with nothing that will ever
answer them. The job sweep fails those and nothing else. A workflow of another executor
in this version is the work of a live process, or of a stopped one that the take-over
continues.

An import whose process stopped before its workflow was enqueued has no workflow at all,
and one whose workflow an older version wrote will never be recovered; the import sweep
runs either again, since its staged file is still on disk. One whose workflow ended
without recording an outcome is failed. The export sweep treats an export the same way,
since the version it writes is still stored.

A cancelled import whose outcome step failed every attempt leaves the network it saved;
``discard_networks_of_cancelled_imports`` deletes it under the outcome step's own guard.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass
from typing import Protocol

from dbos import DBOS, WorkflowStatus, WorkflowStatusString
from tz_ps_datawarehouse import DurableRunStore, ExportStore, ImportStore
from tz_ps_models import (
    ExportFailureReason,
    ExportOutcome,
    FailureReason,
    ImportFailureReason,
    ImportOutcome,
    Job,
    NetworkImport,
    Outcome,
    RecordResult,
)
from tz_ps_ports import ExportSteps, ImportSteps

from tz_ps_durable_runner.executor import submit_export_workflow, submit_import_workflow
from tz_ps_durable_runner.runtime import JobCompletion, build_workflow_id

logger = logging.getLogger(__name__)

_LIVE_STATUSES = frozenset(
    {
        WorkflowStatusString.ENQUEUED.value,
        WorkflowStatusString.PENDING.value,
        WorkflowStatusString.DELAYED.value,
    }
)


_IMPORT_ENDED_WITHOUT_OUTCOME = ImportOutcome.build_failure(
    ImportFailureReason.UNKNOWN, "the import stopped unexpectedly; the server log holds the cause"
)

_EXPORT_ENDED_WITHOUT_OUTCOME = ExportOutcome.build_failure(
    ExportFailureReason.UNKNOWN, "the export stopped unexpectedly; the server log holds the cause"
)


def mark_stranded_jobs_failed(store: DurableRunStore, completion: JobCompletion) -> list[str]:
    stranded = [
        pending.job_id
        for pending in store.list_pending_dispatches()
        if _is_stranded(store, pending)
    ]
    for job_id in stranded:
        completion.record_outcome(job_id, _build_stranded_outcome(job_id))
    if stranded:
        logger.warning("failed %d stranded jobs, the first is %r", len(stranded), stranded[0])
    return stranded


def _is_stranded(store: DurableRunStore, pending: Job) -> bool:
    if _has_finished(store, pending.job_id):
        # list_pending_dispatches() is a snapshot and DBOS's recovery thread is already
        # running, so a job can reach its outcome between the two.
        return False
    if pending.workflow_id is None:
        return True
    status = DBOS.get_workflow_status(pending.workflow_id)
    return status is None or not _is_recoverable(status)


def _has_finished(store: DurableRunStore, job_id: str) -> bool:
    return store.get_job(job_id).outcome is not None


def _is_recoverable(status: WorkflowStatus) -> bool:
    """Not the executor id: each process has its own, and the take-over continues the work
    of a process that stopped."""
    return status.status in _LIVE_STATUSES and status.app_version == DBOS.application_version


def _build_stranded_outcome(job_id: str) -> Outcome:
    return Outcome.build_failure(
        FailureReason.DISPATCH_ERROR, detail=f"job {job_id}: no workflow will run it"
    )


def submit_stranded_imports(store: ImportStore, steps: ImportSteps) -> list[str]:
    """An import claimed under a workflow id with no workflow is submitted under that
    same id, so a submission racing this sweep starts the one workflow, not two."""
    pending = [
        _PendingJob(found.import_id, found.workflow_id) for found in store.list_pending_dispatches()
    ]
    jobs = _StrandedJobs(
        noun="import",
        claims=store,
        submit_workflow=submit_import_workflow,
        # Through the steps, which delete the staged file once the outcome is recorded.
        record_ended=lambda import_id: steps.record_outcome(
            import_id, _IMPORT_ENDED_WITHOUT_OUTCOME
        ),
    )
    return _submit_stranded(jobs, pending)


def submit_stranded_exports(store: ExportStore, steps: ExportSteps) -> list[str]:
    """As ``submit_stranded_imports`` does for imports."""
    pending = [
        _PendingJob(found.export_id, found.workflow_id) for found in store.list_pending_dispatches()
    ]
    jobs = _StrandedJobs(
        noun="export",
        claims=store,
        submit_workflow=submit_export_workflow,
        record_ended=lambda export_id: steps.record_outcome(
            export_id, _EXPORT_ENDED_WITHOUT_OUTCOME
        ),
    )
    return _submit_stranded(jobs, pending)


class _Claim(Protocol):
    @property
    def workflow_id(self) -> str | None: ...

    @property
    def outcome(self) -> object | None: ...


class _Claims(Protocol):
    def get(self, job_id: str, /) -> _Claim: ...

    def record_dispatch(self, job_id: str, workflow_id: str, /) -> RecordResult: ...

    def record_redispatch(self, job_id: str, held_by: str, workflow_id: str, /) -> RecordResult: ...


@dataclass(frozen=True)
class _PendingJob:
    job_id: str
    workflow_id: str | None


@dataclass(frozen=True)
class _StrandedJobs:
    noun: str
    claims: _Claims
    submit_workflow: Callable[[str, str], None]
    record_ended: Callable[[str], None]


def _submit_stranded(jobs: _StrandedJobs, pending: list[_PendingJob]) -> list[str]:
    submitted = []
    for job in pending:
        try:
            if _submit_stranded_job(jobs, job):
                submitted.append(job.job_id)
        except Exception:
            # One job must not stop the server from starting.
            logger.exception("the sweep could not settle %s %r", jobs.noun, job.job_id)
    if submitted:
        logger.warning(
            "submitted %d stranded %ss again, the first is %r",
            len(submitted),
            jobs.noun,
            submitted[0],
        )
    return submitted


def discard_networks_of_cancelled_imports(store: ImportStore, steps: ImportSteps) -> list[str]:
    """Reads only the cancelled imports not yet marked cleaned up. One whose workflow can
    still run is left to its outcome step: its save may not have happened yet, so finding
    no network here would mark it cleaned up too soon."""
    discarded = []
    for cancelled in store.list_cancelled_to_clean_up():
        if _can_still_run(cancelled):
            continue
        try:
            steps.discard_cancelled_network(cancelled.import_id)
        except Exception:
            # One import must not stop the server from starting; the next start-up tries again.
            logger.exception(
                "the sweep could not discard the network of import %r", cancelled.import_id
            )
            continue
        discarded.append(cancelled.import_id)
    return discarded


def _can_still_run(cancelled: NetworkImport) -> bool:
    if cancelled.workflow_id is None:
        return False
    status = DBOS.get_workflow_status(cancelled.workflow_id)
    return status is not None and _is_recoverable(status)


def _submit_stranded_job(jobs: _StrandedJobs, pending: _PendingJob) -> bool:
    if jobs.claims.get(pending.job_id).outcome is not None:
        # list_pending_dispatches() is a snapshot, and a submission that failed to
        # enqueue records its outcome while this sweep runs.
        return False
    if pending.workflow_id is None:
        _submit_unclaimed(jobs, pending.job_id)
        return True
    status = DBOS.get_workflow_status(pending.workflow_id)
    if status is None:
        jobs.submit_workflow(pending.job_id, pending.workflow_id)
        return True
    if status.status in _LIVE_STATUSES:
        if _is_recoverable(status):
            return False
        return _submit_again(jobs, pending.job_id, pending.workflow_id)
    if status.status != WorkflowStatusString.SUCCESS.value:
        _record_ended_if_still_claimed(jobs, pending)
    return False


def _record_ended_if_still_claimed(jobs: _StrandedJobs, pending: _PendingJob) -> None:
    """Reads the claim after the workflow's status: a sweep moves the claim before it
    cancels the workflow, so another sweep's cancel is seen as a moved claim."""
    if jobs.claims.get(pending.job_id).workflow_id == pending.workflow_id:
        jobs.record_ended(pending.job_id)


def _submit_unclaimed(jobs: _StrandedJobs, job_id: str) -> None:
    workflow_id = build_workflow_id(job_id)
    if jobs.claims.record_dispatch(job_id, workflow_id) is RecordResult.APPLIED:
        jobs.submit_workflow(job_id, workflow_id)


def _submit_again(jobs: _StrandedJobs, job_id: str, stranded: str) -> bool:
    """Claims before it cancels: a start-up that stops between the two leaves the new
    claim with no workflow, which the next sweep submits. Cancelled first, the job would
    hold a cancelled workflow that no sweep takes for stranded."""
    workflow_id = build_workflow_id(job_id)
    if jobs.claims.record_redispatch(job_id, stranded, workflow_id) is not RecordResult.APPLIED:
        return False
    DBOS.cancel_workflow(stranded)
    jobs.submit_workflow(job_id, workflow_id)
    return True
