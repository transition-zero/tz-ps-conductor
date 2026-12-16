from __future__ import annotations

from collections.abc import Callable, Iterable

from tz_ps_datawarehouse import WorkflowRunStore
from tz_ps_models import StepRecord, StepStatus, WorkflowRunRecord

from tz_ps_workflow._step_keys import build_pass_row_key, iterate_keys_around

# Answers the row of a step key in the run that recorded its output.
type RecordingRowFinder = Callable[[str], StepRecord | None]


def read_pass_count(find_recording_row: RecordingRowFinder, loop_key: str) -> int:
    """A run that reuses a loop, or a pass around it, writes no row of its passes, so
    their count comes from the run that recorded them."""
    count = 0
    while find_recording_row(build_pass_row_key(loop_key, count + 1)) is not None:
        count += 1
    return count


class RecordingRuns:
    """Finds the run whose objects hold the recorded output of a step key of one run. A reused
    row names the run that recorded its output. That run recorded each step of a reused pass or
    loop, or reused the step in turn, so the search goes on in the rows of that run."""

    def __init__(
        self,
        run_id: str,
        list_own_steps: Callable[[], Iterable[StepRecord]],
        store: WorkflowRunStore,
    ) -> None:
        self._run_id = run_id
        self._list_own_steps = list_own_steps
        self._store = store
        # An earlier run has ended, so its rows do not change.
        self._earlier_steps: dict[str, list[StepRecord]] = {}

    def read_recording_run_id(self, step_key: str) -> str:
        run_id = self._run_id
        reused_from = _find_reused_from(self._list_own_steps(), step_key)
        while reused_from is not None:
            run_id = reused_from
            reused_from = _find_reused_from(self._list_earlier_steps(run_id), step_key)
        return run_id

    def find_recording_row(self, step_key: str) -> StepRecord | None:
        """The row of ``step_key`` in the run that recorded its output, which is never a
        reused row."""
        run_id = self.read_recording_run_id(step_key)
        steps = (
            self._list_own_steps() if run_id == self._run_id else self._list_earlier_steps(run_id)
        )
        return next((step for step in steps if step.step_key == step_key), None)

    def _list_earlier_steps(self, run_id: str) -> list[StepRecord]:
        if run_id not in self._earlier_steps:
            self._earlier_steps[run_id] = self._store.list_steps(run_id)
        return self._earlier_steps[run_id]


def build_recording_run_finder(
    record: WorkflowRunRecord,
    list_own_steps: Callable[[], Iterable[StepRecord]],
    store: WorkflowRunStore,
) -> Callable[[str], str] | None:
    """``None`` for a run that is not from a step, because it reuses no output."""
    runs = _build_recording_runs(record, list_own_steps, store)
    return None if runs is None else runs.read_recording_run_id


def build_recording_row_finder(
    record: WorkflowRunRecord,
    list_own_steps: Callable[[], Iterable[StepRecord]],
    store: WorkflowRunStore,
) -> Callable[[str], StepRecord | None] | None:
    """``None`` for a run that is not from a step, because it reuses no row."""
    runs = _build_recording_runs(record, list_own_steps, store)
    return None if runs is None else runs.find_recording_row


def _build_recording_runs(
    record: WorkflowRunRecord,
    list_own_steps: Callable[[], Iterable[StepRecord]],
    store: WorkflowRunStore,
) -> RecordingRuns | None:
    if record.request.from_run_id is None:
        return None
    return RecordingRuns(record.run_id, list_own_steps, store)


def _find_reused_from(steps: Iterable[StepRecord], step_key: str) -> str | None:
    """The run that the reused row of ``step_key`` names, or the reused row of the outermost
    pass or loop around it."""
    reused = {
        step.step_key: step.reused_from_run_id for step in steps if step.status is StepStatus.REUSED
    }
    return next((reused[key] for key in iterate_keys_around(step_key) if key in reused), None)
