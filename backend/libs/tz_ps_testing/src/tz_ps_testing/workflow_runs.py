from __future__ import annotations

import asyncio
from typing import Final

from tz_ps_models import StepStatus
from tz_ps_workflow import WorkflowRun

RUN_SECONDS: Final = 30.0


def wait_for_run(run: WorkflowRun, seconds: float = RUN_SECONDS) -> WorkflowRun:
    """Waits for the end of ``run`` from a test with no event loop of its own."""

    async def wait() -> WorkflowRun:
        return await run

    return asyncio.run(asyncio.wait_for(wait(), timeout=seconds))


def list_step_keys_and_statuses(run: WorkflowRun) -> list[tuple[str, StepStatus]]:
    return [(record.step_key, record.status) for record in run.list_step_statuses()]
