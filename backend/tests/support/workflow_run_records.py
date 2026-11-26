from __future__ import annotations

import time
from typing import Final
from uuid import uuid4

from tz_ps_models import WorkflowRunRequest

from tz_ps_conductor.dependencies import get_persistence, get_workflow_run_store

EXECUTOR: Final = "notebook"


def create_workflow_run(request: WorkflowRunRequest) -> str:
    """Writes the run as the notebook that starts it writes it, and answers its id."""
    run_id = uuid4().hex
    # Without a live beat, the take-over loop of the API takes the run from the notebook.
    get_persistence().heartbeat_store.record_beat(EXECUTOR, time.time())
    get_workflow_run_store().create(run_id, request, executor_id=EXECUTOR)
    return run_id
