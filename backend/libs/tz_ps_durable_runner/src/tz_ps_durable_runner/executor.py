from __future__ import annotations

from collections.abc import Mapping

from dbos import DBOS, SetWorkflowID
from tz_ps_datawarehouse import DurableJobStore
from tz_ps_models import JobId, NetworkModel
from tz_ps_ports import Executor

from tz_ps_durable_runner.config import RetryPolicy
from tz_ps_durable_runner.runtime import QUEUE_NAME, run_solve, workflow_id_for


class DbosExecutor(Executor):
    def __init__(self, dispatches: DurableJobStore, retries: RetryPolicy) -> None:
        self._dispatches = dispatches
        self._retries = retries

    def solve(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        workflow_id = workflow_id_for(job_id)
        self._dispatches.record_dispatch(job_id, workflow_id)
        with SetWorkflowID(workflow_id):
            DBOS.enqueue_workflow(QUEUE_NAME, run_solve, job_id, model, params, self._retries)
