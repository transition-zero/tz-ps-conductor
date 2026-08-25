from __future__ import annotations

from collections.abc import Mapping

from dbos import DBOS, SetWorkflowID
from tz_ps_datawarehouse import DurableRunStore
from tz_ps_models import JobId, NetworkRef, RecordResult
from tz_ps_ports import Executor

from tz_ps_durable_runner.config import RetryPolicy
from tz_ps_durable_runner.runtime import QUEUE_NAME, run_solve, workflow_id_for


class DbosExecutor(Executor):
    def __init__(
        self, dispatches: DurableRunStore, retries: RetryPolicy, storage_retries: RetryPolicy
    ) -> None:
        self._dispatches = dispatches
        self._retries = retries
        self._storage_retries = storage_retries

    def solve(self, job_id: JobId, network: NetworkRef, params: Mapping[str, object]) -> None:
        workflow_id = workflow_id_for(job_id)
        if self._dispatches.record_dispatch(job_id, workflow_id) is not RecordResult.APPLIED:
            # Another dispatch holds the job; enqueueing would run one job twice.
            return
        with SetWorkflowID(workflow_id):
            # Both policies are resolved here and enqueued with the workflow, so a
            # replay keeps the policies the job started with.
            DBOS.enqueue_workflow(
                QUEUE_NAME,
                run_solve,
                job_id,
                network,
                params,
                self._retries,
                self._storage_retries,
            )
