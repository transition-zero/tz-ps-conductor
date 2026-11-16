from __future__ import annotations

import asyncio
import copy
import time
from collections.abc import Callable, Generator, Mapping
from concurrent.futures import Future
from dataclasses import dataclass
from typing import Any, Final

from pydantic import JsonValue
from tz_ps_datawarehouse import WorkflowRunStore
from tz_ps_models import StepRecord, WorkflowRunState, WorkflowRunStatus

from tz_ps_workflow._graph import WorkflowGraph
from tz_ps_workflow._node_statuses import NodeState, list_node_statuses
from tz_ps_workflow._pass_statuses import PassState, list_pass_statuses
from tz_ps_workflow._reports import Report
from tz_ps_workflow._run_solve_params import SolveParamsByFramework
from tz_ps_workflow._step_outputs import StepOutputs
from tz_ps_workflow.errors import ReportNotFoundError

DEFAULT_POLL_SECONDS: Final = 1.0


@dataclass(frozen=True)
class RunContents:
    """What a handle reads through the run's stored code: the graph, the values, the solve
    params and the step outputs."""

    graph: WorkflowGraph
    values: Mapping[str, object]
    solve_params: SolveParamsByFramework
    outputs: StepOutputs


class WorkflowRun:
    """A run, as the workflow run store holds it. ``await run`` waits for its end, whatever
    the outcome, and answers the run."""

    def __init__(
        self,
        run_id: str,
        store: WorkflowRunStore,
        load_contents: Callable[[], RunContents],
        ended: Future[None] | None,
        takeover_seconds: float,
    ) -> None:
        """``load_contents`` runs on the first read of the values, an output or the node or
        pass statuses, so the status reads also where the stored code cannot be parsed.
        ``ended`` ends when this process ends the run, and is ``None`` for a run that this
        process did not start. ``takeover_seconds`` is the durable runtime's take-over limit,
        which ``cancel`` uses to tell a run that a live process holds from one that none
        does."""
        self._run_id = run_id
        self._store = store
        self._load_contents = load_contents
        self._contents: RunContents | None = None
        self._ended = ended
        self._takeover_seconds = takeover_seconds

    @property
    def run_id(self) -> str:
        return self._run_id

    @property
    def values(self) -> dict[str, object]:
        """The value of each variable, as the run started with it: a default included, and
        each ``NetworkRef`` pinned to the version that was current."""
        return dict(self._get_contents().values)

    @property
    def solve_params(self) -> dict[str, dict[str, JsonValue]]:
        solve_params = self._get_contents().solve_params
        return {
            framework: copy.deepcopy(dict(params)) for framework, params in solve_params.items()
        }

    def get_status(self) -> WorkflowRunState:
        """The status, with a note, for example why the run failed before any step could."""
        return self._store.get(self._run_id).state

    def cancel(self) -> None:
        """Stops the run before its next step, and stops the solve it runs now, if any. A
        step that is not a solve runs to its end and keeps its output. A run that no live
        process holds ends as cancelled at once, so a run waiting for a process with its step
        package does not hold its workflow for good. A run that has ended stays as it is."""
        self._store.record_cancel(self._run_id, time.time() - self._takeover_seconds)

    def list_step_statuses(self) -> list[StepRecord]:
        return self._store.list_steps(self._run_id)

    def list_node_statuses(self) -> list[NodeState]:
        """``tz_ps_workflow.graph.list_node_statuses`` for the graph that the run stored."""
        return list_node_statuses(*self._read_status_inputs())

    def list_pass_statuses(self) -> list[PassState]:
        """``tz_ps_workflow.graph.list_pass_statuses`` for the graph that the run stored."""
        return list_pass_statuses(*self._read_status_inputs())

    def get_report(self, step_key: str) -> Report:
        """The report that the collect step ``step_key`` made. Raises ReportNotFoundError when
        the run holds none for that step, which a collect step that has not ended does not."""
        record = self._store.find_report(self._run_id, step_key)
        if record is None:
            raise ReportNotFoundError(
                f"the run {self._run_id!r} holds no report for the step {step_key!r}"
            )
        return Report.model_validate_json(record.report_json)

    def list_reports(self) -> list[Report]:
        """The report of each collect step that ended, in the order of their step keys."""
        records = self._store.list_reports(self._run_id)
        return [Report.model_validate_json(record.report_json) for record in records]

    def get_step_output(self, step_key: str) -> object:
        """The output of a RECORD step that answered, of a pass that ended, by its pass key as
        ``years/7``, or of a loop that ended, by its loop key, read from storage. A pass of
        ``loop_until`` keeps the value that it gives to the next pass. A RECOMPUTE step keeps
        none, so it raises StepOutputNotRecordedError."""
        return self._get_contents().outputs.read_output(step_key)

    def _read_status_inputs(
        self,
    ) -> tuple[WorkflowGraph, list[StepRecord], WorkflowRunStatus]:
        graph = self._get_contents().graph
        # The status goes first: a run that ends between the reads then shows as running, not
        # as ended without its last step records.
        status = self.get_status().status
        return graph, self.list_step_statuses(), status

    def _get_contents(self) -> RunContents:
        if self._contents is None:
            self._contents = self._load_contents()
        return self._contents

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
        if ended is not None:
            # The store holds the end before this process ends the future.
            await asyncio.wait({ended}, timeout=DEFAULT_POLL_SECONDS)
            if ended.done():
                ended.result()
        return self
