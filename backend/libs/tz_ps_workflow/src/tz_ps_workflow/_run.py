from __future__ import annotations

import asyncio
from collections.abc import Generator, Mapping
from typing import Any

from tz_ps_models import StepRecord, WorkflowRunStatus

from tz_ps_workflow._run_report import RunReport


class WorkflowRun:
    """A run in this process. ``await run`` waits for its end, whatever the outcome, and
    answers the run."""

    def __init__(self, run_id: str, values: Mapping[str, object], report: RunReport) -> None:
        self._run_id = run_id
        self._values = dict(values)
        self._report = report

    @property
    def run_id(self) -> str:
        return self._run_id

    @property
    def values(self) -> dict[str, object]:
        """The value of each variable, as the run started with it: a default included, and
        each ``NetworkRef`` pinned to the version that was current."""
        return dict(self._values)

    def get_status(self) -> WorkflowRunStatus:
        return self._report.status

    def list_step_statuses(self) -> list[StepRecord]:
        return self._report.list_steps()

    def __await__(self) -> Generator[Any, None, WorkflowRun]:
        return self._wait_until_ended().__await__()

    async def _wait_until_ended(self) -> WorkflowRun:
        await asyncio.wrap_future(self._report.ended)
        return self
