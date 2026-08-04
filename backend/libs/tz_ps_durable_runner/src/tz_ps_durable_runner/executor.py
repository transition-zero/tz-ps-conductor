"""DBOS-backed Executor: enqueue the solve as a durable workflow and return.

Fire-and-forget, like the thread executor — the difference is that DBOS has
checkpointed the workflow and its inputs, so an interrupted solve is re-run when
the process comes back.

The workflow id is deliberately *not* the job id. A job outlives the workflow
carrying it: when DBOS can no longer reach that workflow, reconciliation forks a
replacement, and DBOS chooses the forked id. Reusing the job id would also make
a re-dispatch a no-op, since DBOS treats an assigned id as an idempotency key.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable, Mapping

from dbos import DBOS, SetWorkflowID
from tz_ps_models import JobId, NetworkModel
from tz_ps_ports import Executor

from tz_ps_durable_runner.dispatch_log import DispatchLog
from tz_ps_durable_runner.workflow import QUEUE_NAME, run_solve

SolveWorkflow = Callable[[JobId, NetworkModel, Mapping[str, object]], None]

_SUFFIX_LENGTH = 8


def workflow_id_for(job_id: JobId) -> str:
    """A fresh workflow id that still names its job, so logs stay greppable."""
    return f"{job_id}:{uuid.uuid4().hex[:_SUFFIX_LENGTH]}"


class DbosExecutor(Executor):
    def __init__(self, dispatches: DispatchLog, workflow: SolveWorkflow = run_solve) -> None:
        # The workflow is injected so a dispatch-only or reply-awaiting body can
        # replace it without touching this adapter.
        self._dispatches = dispatches
        self._workflow = workflow

    def solve(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        workflow_id = workflow_id_for(job_id)
        self._dispatches.record_dispatch(job_id, workflow_id)
        with SetWorkflowID(workflow_id):
            DBOS.enqueue_workflow(QUEUE_NAME, self._workflow, job_id, model, params)
