from __future__ import annotations

import threading
from concurrent.futures import Future
from datetime import UTC, datetime

from tz_ps_models import StepRecord, StepStatus, WorkflowRunStatus


class RunReport:
    """The status of one run and of each of its steps, as the run's own process holds them.
    The engine's threads write it and the handle reads it, under one lock."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._status = WorkflowRunStatus.QUEUED
        self._steps: dict[str, StepRecord] = {}
        self.ended: Future[None] = Future()

    @property
    def status(self) -> WorkflowRunStatus:
        with self._lock:
            return self._status

    def list_steps(self) -> list[StepRecord]:
        with self._lock:
            return list(self._steps.values())

    def record_run_started(self) -> None:
        with self._lock:
            self._status = WorkflowRunStatus.RUNNING

    def record_run_ended(self, status: WorkflowRunStatus) -> None:
        with self._lock:
            self._status = status
        self.ended.set_result(None)

    def record_step_started(self, step_key: str) -> None:
        record = StepRecord(step_key=step_key, status=StepStatus.RUNNING, started_at=_build_now())
        with self._lock:
            self._steps[step_key] = record

    def record_step_succeeded(self, step_key: str) -> None:
        self._update_step(step_key, status=StepStatus.SUCCEEDED, finished_at=_build_now())

    def record_step_infeasible(self, step_key: str, detail: str | None) -> None:
        self._update_step(
            step_key, status=StepStatus.INFEASIBLE, finished_at=_build_now(), detail=detail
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
            error_type=type(error).__name__,
            error_message=str(error),
        )

    def _update_step(self, step_key: str, **fields: object) -> None:
        with self._lock:
            self._steps[step_key] = self._steps[step_key].model_copy(update=fields)


def _build_now() -> datetime:
    return datetime.now(UTC)
