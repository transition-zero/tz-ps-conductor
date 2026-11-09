from __future__ import annotations

import concurrent.futures
import contextvars
from collections.abc import Callable, Mapping

from dbos import DBOS, SetWorkflowID, WorkflowStatusString
from tz_ps_datawarehouse import DurableRunStore, ImportStore
from tz_ps_models import RecordResult, RunInput, RunTarget
from tz_ps_ports import Executor, ImportExecutor, MeasuresWritten, WorkflowRunExecutor

from tz_ps_durable_runner.config import RetryPolicy
from tz_ps_durable_runner.runtime import (
    APPLICATION_VERSION,
    IMPORT_QUEUE_NAME,
    MEASURES_QUEUE_NAME,
    QUEUE_NAME,
    RUN_QUEUE_NAME,
    build_run_workflow_id,
    build_workflow_id,
    import_durably,
    run_workflow_durably,
    solve_durably,
    write_missing_measures_durably,
)

_MEASURES_JOB = "measures"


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
        workflow_id = self._dispatches.get_job(job_id).workflow_id
        if workflow_id is None:
            return
        # cancel_workflow refuses to run on a thread with a running event loop.
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            pool.submit(DBOS.cancel_workflow, workflow_id).result()


class DbosImportExecutor(ImportExecutor):
    def __init__(self, dispatches: ImportStore) -> None:
        self._dispatches = dispatches

    def submit_import(self, import_id: str) -> None:
        workflow_id = build_workflow_id(import_id)
        if self._dispatches.record_dispatch(import_id, workflow_id) is not RecordResult.APPLIED:
            return
        submit_import_workflow(import_id, workflow_id)


class DbosWorkflowRunExecutor(WorkflowRunExecutor):
    @property
    def executor_id(self) -> str:
        return DBOS.executor_id

    def submit_workflow_run(self, run_id: str) -> None:
        submit_root_workflow(
            build_run_workflow_id(run_id), RUN_QUEUE_NAME, run_workflow_durably, run_id
        )


def submit_import_workflow(import_id: str, workflow_id: str) -> None:
    """DBOS takes the workflow id as an idempotency key, so a second submission under an
    id it already holds starts nothing."""
    submit_root_workflow(workflow_id, IMPORT_QUEUE_NAME, import_durably, import_id)


def submit_root_workflow(
    workflow_id: str, queue_name: str, workflow: Callable[..., None], *args: object
) -> None:
    """DBOS refuses a workflow started inside a step, and makes one started inside a workflow
    its child, so this leaves the caller's DBOS context behind."""
    if DBOS.workflow_id is None:
        _submit_to_queue(workflow_id, queue_name, workflow, *args)
        return
    contextvars.Context().run(_submit_to_queue, workflow_id, queue_name, workflow, *args)


def _submit_to_queue(
    workflow_id: str, queue_name: str, workflow: Callable[..., None], *args: object
) -> None:
    with SetWorkflowID(workflow_id):
        DBOS.enqueue_workflow(queue_name, workflow, *args)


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


def get_measures_backfill_result(workflow_id: str) -> list[MeasuresWritten]:
    """Waits for the backfill to end, and answers what each run it listed gained."""
    result: list[MeasuresWritten] = DBOS.retrieve_workflow(workflow_id).get_result()
    return result
