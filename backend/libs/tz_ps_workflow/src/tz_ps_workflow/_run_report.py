from __future__ import annotations

import logging
import threading
from collections.abc import Sequence
from concurrent.futures import Future
from datetime import UTC, datetime
from typing import Final

from pydantic import JsonValue
from tz_ps_datawarehouse import WorkflowRunStore
from tz_ps_models import (
    RecordResult,
    StepRecord,
    StepStatus,
    WorkflowRunState,
    WorkflowRunStatus,
)
from tz_ps_models.types import normalise_storable_text

from tz_ps_workflow._pass_ends import build_pass_end
from tz_ps_workflow._step_errors import find_error_type
from tz_ps_workflow._step_keys import is_step_key_in_pass

logger = logging.getLogger(__name__)

# A row with one of these has not ended, so it holds no status worth keeping on a replay.
_UNENDED: Final = frozenset({StepStatus.NOT_STARTED, StepStatus.RUNNING})


class RunReport:
    """The status of each step of one run. The engine's threads change it, and it writes
    the steps that changed to the store only when the engine calls ``write_steps``."""

    def __init__(self, run_id: str, held_by: str | None, store: WorkflowRunStore) -> None:
        self._run_id = run_id
        self._held_by = held_by
        self._store = store
        self._lock = threading.Lock()
        # Held across a store write, so two writes cannot reach the store out of order.
        self._write_lock = threading.Lock()
        self._steps: dict[str, StepRecord] = {}
        self._unwritten: dict[str, StepRecord] = {}
        self._branches_keys: set[str] = set()
        self._prior: dict[str, StepRecord] = {}
        self.ended: Future[None] = Future()

    def is_cancel_requested(self) -> bool:
        """Read from the store, so a cancel from any process reaches the run."""
        return self._store.get(self._run_id).is_cancel_requested

    def record_run_started(self) -> None:
        self._store.mark_running(self._run_id)

    def record_run_ended(self, state: WorkflowRunState) -> RecordResult | None:
        """Never raises: the first error of the store reaches the caller of ``ended``.
        Answers what the store did with the end, and None when ``record_outcome`` itself
        raised. APPLIED alone says that this run's end is the one the store holds: a process
        that another took the run from gets CONFLICT."""
        recorded, error = self._record_end(state)
        if error is None:
            self.ended.set_result(None)
            return recorded
        logger.warning("workflow run %s could not record its end: %s", self._run_id, error)
        self.ended.set_exception(error)
        return recorded

    def _record_end(self, state: WorkflowRunState) -> tuple[RecordResult | None, Exception | None]:
        """Records the status even when the last batch fails, or the run reads running."""
        first_error: Exception | None = None
        recorded: RecordResult | None = None
        try:
            self.write_steps()
        except Exception as error:
            first_error = error
        if state.status is WorkflowRunStatus.CANCELLED:
            try:
                self._cancel_running_steps()
            except Exception as error:
                first_error = first_error or error
        try:
            recorded = self._store.record_outcome(
                self._run_id, self._held_by, state.status, state.note
            )
        except Exception as error:
            first_error = first_error or error
        return recorded, first_error

    def _cancel_running_steps(self) -> None:
        """Ends a step that reads running in the store, such as one a stopped process left."""
        stored = self._store.list_steps(self._run_id)
        finished_at = _build_now()
        cancelled = [
            step.model_copy(update={"status": StepStatus.CANCELLED, "finished_at": finished_at})
            for step in stored
            if step.status is StepStatus.RUNNING
        ]
        if cancelled:
            self._store.record_steps(self._run_id, cancelled)

    def get_step(self, step_key: str) -> StepRecord:
        with self._lock:
            return self._steps[step_key]

    def list_steps(self) -> list[StepRecord]:
        with self._lock:
            return list(self._steps.values())

    def list_failed_steps(self) -> list[StepRecord]:
        with self._lock:
            return [step for step in self._steps.values() if step.status is StepStatus.FAILED]

    def write_steps(self) -> RecordResult:
        """CONFLICT when the store holds the run as ended, so it wrote no step of it."""
        with self._write_lock:
            unwritten = self._list_unwritten()
            if not unwritten:
                return RecordResult.APPLIED
            recorded = self._store.record_steps(self._run_id, unwritten)
            if recorded is RecordResult.APPLIED:
                self._remove_written(unwritten)
            return recorded

    def record_step_started(self, step_key: str) -> None:
        record = StepRecord(step_key=step_key, status=StepStatus.RUNNING, started_at=_build_now())
        with self._lock:
            self._set_step(record)

    def record_rows_not_started(self, row_keys: Sequence[str], items: Sequence[JsonValue]) -> None:
        """A branch holds a row before it starts, so the modeller sees the whole list at once.
        ``record_steps`` replaces a not started row when the branch begins."""
        started_at = _build_now()
        with self._lock:
            for row_key, item in zip(row_keys, items, strict=True):
                self._set_step(
                    StepRecord(
                        step_key=row_key,
                        status=StepStatus.NOT_STARTED,
                        started_at=started_at,
                        item=item,
                    )
                )

    def record_report(self, step_key: str, report_json: str) -> None:
        """Written straight to the store, not batched, because a report is the result that a
        person reads and no later batch must be able to lose it. Fenced on the executor, so a
        run that another process took over keeps that process's report."""
        self._store.record_report(self._run_id, step_key, report_json, held_by=self._held_by)

    def record_branches_ended(self, branches_key: str, ended: StepStatus) -> None:
        """A failed branch raises nothing, so the row of its branches step is what tells the
        run how to end."""
        with self._lock:
            self._branches_keys.add(branches_key)
        self.record_step_ended(branches_key, ended)

    def find_partial_end(self) -> WorkflowRunStatus | None:
        """The end that a branches step gives the run: ``failed`` when one of them had no
        branch succeed, and ``partially_succeeded`` when one of them had a branch that did not.
        None for a run with no branches step, or whose every branch succeeded, which ends as
        its module ended. A branch's own row is left out: a failed branch is not a failed
        step, because it stops only itself."""
        with self._lock:
            statuses = {self._steps[key].status for key in self._branches_keys}
        if StepStatus.FAILED in statuses:
            return WorkflowRunStatus.FAILED
        if StepStatus.PARTIALLY_SUCCEEDED in statuses:
            return WorkflowRunStatus.PARTIALLY_SUCCEEDED
        return None

    def record_pass_started(self, pass_row_key: str, item: JsonValue) -> None:
        record = StepRecord(
            step_key=pass_row_key, status=StepStatus.RUNNING, started_at=_build_now(), item=item
        )
        with self._lock:
            self._set_step(record)

    def load_prior_rows(self, row_keys: Sequence[str]) -> None:
        """The rows that an earlier attempt of this run wrote, read before this attempt writes
        over them. A branch that replays runs no step, so its children are not in this report
        and ``record_pass_ended`` could not work its end out again."""
        wanted = set(row_keys)
        self._prior = {
            step.step_key: step
            for step in self._store.list_steps(self._run_id)
            if step.step_key in wanted and step.status not in _UNENDED
        }

    def record_pass_replayed(self, pass_row_key: str) -> None:
        """Keeps the status that the attempt which ran the pass wrote. A pass with no such row
        ends as a pass that succeeded."""
        prior = self._prior.get(pass_row_key)
        if prior is None:
            self.record_pass_ended(pass_row_key, StepStatus.SUCCEEDED)
            return
        fields = {"status": prior.status, "finished_at": _build_now(), "detail": prior.detail}
        with self._lock:
            self._set_step(self._steps[pass_row_key].model_copy(update=fields))

    def record_pass_ended(self, pass_row_key: str, ended: StepStatus) -> None:
        with self._lock:
            end = build_pass_end(self._list_steps_in_pass(pass_row_key), ended)
            fields = {"status": end.status, "finished_at": _build_now(), "detail": end.detail}
            self._set_step(self._steps[pass_row_key].model_copy(update=fields))

    def _list_steps_in_pass(self, pass_row_key: str) -> list[StepRecord]:
        return [step for key, step in self._steps.items() if is_step_key_in_pass(key, pass_row_key)]

    def record_step_succeeded(self, step_key: str) -> None:
        self._update_step(step_key, status=StepStatus.SUCCEEDED, finished_at=_build_now())

    def record_step_infeasible(self, step_key: str, detail: str | None) -> None:
        self._update_step(
            step_key,
            status=StepStatus.INFEASIBLE,
            finished_at=_build_now(),
            detail=None if detail is None else normalise_storable_text(detail),
        )

    def record_row_reused(self, row_key: str, reused_from_run_id: str) -> None:
        self._update_step(
            row_key,
            status=StepStatus.REUSED,
            finished_at=_build_now(),
            reused_from_run_id=reused_from_run_id,
        )

    def record_step_ended(self, step_key: str, ended: StepStatus) -> None:
        self._update_step(step_key, status=ended, finished_at=_build_now())

    def record_step_cancelled(self, step_key: str) -> None:
        self._update_step(step_key, status=StepStatus.CANCELLED, finished_at=_build_now())

    def record_step_failed(self, step_key: str, error: BaseException) -> None:
        self._update_step(
            step_key,
            status=StepStatus.FAILED,
            finished_at=_build_now(),
            error_type=find_error_type(error),
            error_message=normalise_storable_text(str(error)),
        )

    def _update_step(self, step_key: str, **fields: object) -> None:
        with self._lock:
            self._set_step(self._steps[step_key].model_copy(update=fields))

    def _set_step(self, record: StepRecord) -> None:
        self._steps[record.step_key] = record
        self._unwritten[record.step_key] = record

    def _list_unwritten(self) -> list[StepRecord]:
        with self._lock:
            return list(self._unwritten.values())

    def _remove_written(self, written: list[StepRecord]) -> None:
        """A step that changed again during the write stays unwritten."""
        with self._lock:
            for record in written:
                if self._unwritten.get(record.step_key) is record:
                    del self._unwritten[record.step_key]


def _build_now() -> datetime:
    return datetime.now(UTC)
