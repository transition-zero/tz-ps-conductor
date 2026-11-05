from __future__ import annotations

import asyncio
from typing import Final

from tz_ps_models import StepStatus
from tz_ps_workflow import WorkflowRun

from tz_ps_composer import Project

RUN_SECONDS: Final = 30.0

RUN_PROJECT: Final = "Demo"


def create_run_project() -> Project:
    return Project.create(RUN_PROJECT)


def get_finished_run(run: WorkflowRun, seconds: float = RUN_SECONDS) -> WorkflowRun:
    """Waits for the end of ``run`` from a test with no event loop of its own."""

    async def get_ended_run() -> WorkflowRun:
        return await run

    return asyncio.run(asyncio.wait_for(get_ended_run(), timeout=seconds))


def list_step_keys_and_statuses(run: WorkflowRun) -> list[tuple[str, StepStatus]]:
    return [(record.step_key, record.status) for record in run.list_step_statuses()]
