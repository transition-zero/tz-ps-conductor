from __future__ import annotations

import concurrent.futures
from collections.abc import Callable, Mapping

from dbos import DBOS, SetWorkflowID, WorkflowStatusString
from tz_ps_datawarehouse import DurableRunStore, ExportStore, ImportStore
from tz_ps_models import RecordResult, RunInput, RunTarget
from tz_ps_ports import (
    Executor,
    ExportExecutor,
    FiguresWritten,
    ImportExecutor,
    MeasuresWritten,
    WorkflowRunExecutor,
)

from tz_ps_durable_runner.config import RetryPolicy
from tz_ps_durable_runner.root_workflows import submit_root_workflow
from tz_ps_durable_runner.runtime import (
    APPLICATION_VERSION,
    EXPORT_QUEUE_NAME,
    IMPORT_QUEUE_NAME,
    MEASURES_QUEUE_NAME,
    QUEUE_NAME,
    build_run_workflow_id,
    build_workflow_id,
    delete_workflows,
    export_durably,
    import_durably,
    solve_durably,
    submit_workflow_run,
    write_missing_figures_durably,
    write_missing_measures_durably,
)

_MEASURES_JOB = "measures"
_FIGURES_JOB = "figures"


class DbosExecutor(Executor):
    def __init__(
        self, dispatches: DurableRunStore, retries: RetryPolicy, storage_retries: RetryPolicy
    ) -> None:
        self._dispatches = dispatches
        self._retries = retries
        self._storage_retries = storage_retries

    def submit_solve(
        self, job_id: str, input: RunInput, target: RunTarget, params: Mapping[str, object]
    ) -> None:
        workflow_id = build_workflow_id(job_id)
        if self._dispatches.record_dispatch(job_id, workflow_id) is not RecordResult.APPLIED:
            # Another dispatch holds the job; enqueueing would run one job twice.
            return
        # Do not read either policy from config inside the workflow: a replay must use the
        # policies the job started with.
        submit_root_workflow(
            workflow_id,
            QUEUE_NAME,
            solve_durably,
            job_id,
            input,
            target,
            params,
            self._retries,
            self._storage_retries,
        )

    def cancel_solve(self, job_id: str) -> None:
        _cancel_off_the_event_loop(
            DBOS.cancel_workflow, self._dispatches.get_job(job_id).workflow_id
        )

    def discard_solve(self, job_id: str) -> None:
        workflow_id = self._dispatches.get_job(job_id).workflow_id
        if workflow_id is None:
            return
        delete_workflows([workflow_id])


class DbosImportExecutor(ImportExecutor):
    def __init__(self, dispatches: ImportStore) -> None:
        self._dispatches = dispatches

    def submit_import(self, import_id: str) -> None:
        workflow_id = build_workflow_id(import_id)
        if self._dispatches.record_dispatch(import_id, workflow_id) is not RecordResult.APPLIED:
            return
        submit_import_workflow(import_id, workflow_id)

    def cancel_import(self, import_id: str) -> None:
        _cancel_off_the_event_loop(
            _cancel_waiting_workflow, self._dispatches.get(import_id).workflow_id
        )


class DbosExportExecutor(ExportExecutor):
    def __init__(self, dispatches: ExportStore) -> None:
        self._dispatches = dispatches

    def submit_export(self, export_id: str) -> None:
        workflow_id = build_workflow_id(export_id)
        if self._dispatches.record_dispatch(export_id, workflow_id) is not RecordResult.APPLIED:
            return
        submit_export_workflow(export_id, workflow_id)

    def cancel_export(self, export_id: str) -> None:
        _cancel_off_the_event_loop(
            _cancel_waiting_workflow, self._dispatches.get(export_id).workflow_id
        )


class DbosWorkflowRunExecutor(WorkflowRunExecutor):
    @property
    def executor_id(self) -> str:
        return DBOS.executor_id

    def submit_workflow_run(self, run_id: str) -> None:
        submit_workflow_run(run_id)

    def discard_workflow_run(self, run_id: str) -> None:
        delete_workflows([build_run_workflow_id(run_id)])


def _cancel_off_the_event_loop(cancel: Callable[[str], None], workflow_id: str | None) -> None:
    """A job no dispatch reached has no workflow to cancel. ``cancel_workflow`` refuses to
    run on a thread with a running event loop, so the cancel goes to a pool of one."""
    if workflow_id is None:
        return
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        pool.submit(cancel, workflow_id).result()


def _cancel_waiting_workflow(workflow_id: str) -> None:
    """A workflow that left the queue reads the cancel itself, before its next step. One
    that has run must not be cancelled: only its outcome step deletes what the job wrote,
    the network an import saved or the file an export wrote. Recovery puts a workflow that
    ran back in the queue, so a waiting workflow with a recorded step is one that ran."""
    status = DBOS.get_workflow_status(workflow_id)
    if status is None or status.status != WorkflowStatusString.ENQUEUED.value:
        return
    if not DBOS.list_workflow_steps(workflow_id, load_output=False, limit=1):
        DBOS.cancel_workflow(workflow_id)


def submit_import_workflow(import_id: str, workflow_id: str) -> None:
    """DBOS takes the workflow id as an idempotency key, so a second submission under an
    id it already holds starts nothing."""
    submit_root_workflow(workflow_id, IMPORT_QUEUE_NAME, import_durably, import_id)


def submit_export_workflow(export_id: str, workflow_id: str) -> None:
    """DBOS takes the workflow id as an idempotency key, as ``submit_import_workflow``
    says."""
    submit_root_workflow(workflow_id, EXPORT_QUEUE_NAME, export_durably, export_id)


def submit_measures_backfill() -> str:
    """The id of the backfill that will next list the runs missing a measure: one still
    waiting in the queue when there is one, since it has not listed them yet, and a new
    one otherwise. One that already runs listed its runs before this call."""
    waiting = DBOS.list_workflows(
        name=write_missing_measures_durably.__qualname__,
        status=WorkflowStatusString.ENQUEUED.value,
        app_version=APPLICATION_VERSION,
        load_input=False,
        load_output=False,
    )
    if waiting:
        return waiting[0].workflow_id
    workflow_id = build_workflow_id(_MEASURES_JOB)
    with SetWorkflowID(workflow_id):
        DBOS.enqueue_workflow(MEASURES_QUEUE_NAME, write_missing_measures_durably)
    return workflow_id


def submit_figures_backfill() -> str:
    """The id of the job that will next list the networks missing a figure: one still
    waiting in the queue when there is one, and a new one otherwise, as
    ``submit_measures_backfill`` answers for the measures."""
    waiting = DBOS.list_workflows(
        name=write_missing_figures_durably.__qualname__,
        status=WorkflowStatusString.ENQUEUED.value,
        app_version=APPLICATION_VERSION,
        load_input=False,
        load_output=False,
    )
    if waiting:
        return waiting[0].workflow_id
    workflow_id = build_workflow_id(_FIGURES_JOB)
    with SetWorkflowID(workflow_id):
        DBOS.enqueue_workflow(MEASURES_QUEUE_NAME, write_missing_figures_durably)
    return workflow_id


def get_figures_backfill_result(workflow_id: str) -> list[FiguresWritten]:
    """Waits for the job to end, and answers what each network it listed gained."""
    result: list[FiguresWritten] = DBOS.retrieve_workflow(workflow_id).get_result()
    return result


def get_measures_backfill_result(workflow_id: str) -> list[MeasuresWritten]:
    """Waits for the backfill to end, and answers what each run it listed gained."""
    result: list[MeasuresWritten] = DBOS.retrieve_workflow(workflow_id).get_result()
    return result
