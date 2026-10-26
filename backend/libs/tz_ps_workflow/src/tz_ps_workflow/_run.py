from __future__ import annotations

import asyncio
import copy
from collections.abc import Generator, Mapping
from concurrent.futures import Future
from typing import Any, Final

from pydantic import JsonValue
from tz_ps_datawarehouse import WorkflowRunStore
from tz_ps_models import StepRecord, WorkflowRunState

from tz_ps_workflow._run_solve_params import SolveParamsByFramework
from tz_ps_workflow._step_outputs import StepOutputs

DEFAULT_POLL_SECONDS: Final = 1.0


class WorkflowRun:
    """A run, as the workflow run store holds it. ``await run`` waits for its end, whatever
    the outcome, and answers the run."""

    def __init__(
        self,
        run_id: str,
        values: Mapping[str, object],
        solve_params: SolveParamsByFramework,
        store: WorkflowRunStore,
        outputs: StepOutputs,
        ended: Future[None] | None,
    ) -> None:
        """``ended`` ends when this process ends the run, and is ``None`` for a run that this
        process did not start."""
        self._run_id = run_id
        self._values = dict(values)
        self._solve_params = copy.deepcopy(
            {framework: dict(params) for framework, params in solve_params.items()}
        )
        self._store = store
        self._outputs = outputs
        self._ended = ended

    @property
    def run_id(self) -> str:
        return self._run_id

    @property
    def values(self) -> dict[str, object]:
        """The value of each variable, as the run started with it: a default included, and
        each ``NetworkRef`` pinned to the version that was current."""
        return dict(self._values)

    @property
    def solve_params(self) -> dict[str, dict[str, JsonValue]]:
        return copy.deepcopy(self._solve_params)

    def get_status(self) -> WorkflowRunState:
        """The status, with a note, for example why the run failed before any step could."""
        return self._store.get(self._run_id).state

    def list_step_statuses(self) -> list[StepRecord]:
        return self._store.list_steps(self._run_id)

    def get_step_output(self, step_key: str) -> object:
        """The output of a RECORD step that answered, read from storage. A RECOMPUTE step
        keeps none, so it raises StepOutputNotRecordedError."""
        return self._outputs.read_output(step_key)

    def __await__(self) -> Generator[Any, None, WorkflowRun]:
        return self._get_ended_run().__await__()

    async def _get_ended_run(self) -> WorkflowRun:
        """Wakes when this process ends the run, and reads the store at an interval, as
        another process can end it. Raises the store's error when the end was not
        recorded."""
        ended = None if self._ended is None else asyncio.wrap_future(self._ended)
        while not self.get_status().status.is_terminal:
            if ended is None:
                await asyncio.sleep(DEFAULT_POLL_SECONDS)
                continue
            finished, _ = await asyncio.wait({ended}, timeout=DEFAULT_POLL_SECONDS)
            if finished:
                break
        # The store holds the end before this process ends the future.
        await asyncio.wait({ended}, timeout=DEFAULT_POLL_SECONDS)
        if ended.done():
            ended.result()
        return self
