from __future__ import annotations

import logging
import threading
from concurrent.futures import Future
from datetime import UTC, datetime

from tz_ps_datawarehouse import WorkflowRunStore
from tz_ps_models import (
    RecordResult,
    StepRecord,
    StepStatus,
    WorkflowRunState,
    WorkflowRunStatus,
)
from tz_ps_models.types import normalise_storable_text

from tz_ps_workflow._step_errors import find_error_type

logger = logging.getLogger(__name__)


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

    def record_step_succeeded(self, step_key: str) -> None:
        self._update_step(step_key, status=StepStatus.SUCCEEDED, finished_at=_build_now())

    def record_step_infeasible(self, step_key: str, detail: str | None) -> None:
        self._update_step(
            step_key,
            status=StepStatus.INFEASIBLE,
            finished_at=_build_now(),
            detail=None if detail is None else normalise_storable_text(detail),
        )

    def record_step_not_converged(self, step_key: str) -> None:
        self._update_step(step_key, status=StepStatus.NOT_CONVERGED, finished_at=_build_now())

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
