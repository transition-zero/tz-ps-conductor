from __future__ import annotations

import contextvars
from collections.abc import Callable

from dbos import DBOS, SetWorkflowID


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
