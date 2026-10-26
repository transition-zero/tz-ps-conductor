from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime
from enum import StrEnum
from typing import Final

from pydantic import BaseModel, ConfigDict, JsonValue

CANCEL_REQUESTED_NOTE: Final = "cancel requested"


class WorkflowRunStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    NOT_CONVERGED = "not_converged"
    FAILED = "failed"
    CANCELLED = "cancelled"

    @property
    def is_terminal(self) -> bool:
        return self not in {WorkflowRunStatus.QUEUED, WorkflowRunStatus.RUNNING}


class StepStatus(StrEnum):
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    INFEASIBLE = "infeasible"
    NOT_CONVERGED = "not_converged"
    FAILED = "failed"
    CANCELLED = "cancelled"


class StepRecord(BaseModel):
    """``error_type`` and ``error_message`` are set on a failed step alone, and ``detail``,
    the reason a solve was not feasible, on an infeasible step alone."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    step_key: str
    status: StepStatus
    started_at: datetime
    finished_at: datetime | None = None
    error_type: str | None = None
    error_message: str | None = None
    detail: str | None = None


class RequiredStep(BaseModel):
    """A step that a run calls, as the process that started the run had it: ``package`` is
    the distribution whose entry point announced ``module``."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    name: str
    version: int
    module: str
    package: str


class WorkflowRunRequest(BaseModel):
    """``code_hash`` is the SHA-256 of the generated module's text, in hex, and ``values``
    holds the value of each variable as JSON. ``steps`` holds the version of each step, which
    the stored module does not."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    code_hash: str
    values: Mapping[str, JsonValue]
    steps: tuple[RequiredStep, ...] = ()


class WorkflowRunState(BaseModel):
    """``note`` says why a run failed before any step could, for example because its stored
    code is not generated code, or what a live run waits for."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    status: WorkflowRunStatus
    note: str | None = None

    def __str__(self) -> str:
        return self.status.value if self.note is None else f"{self.status.value}, {self.note}"


class WorkflowRunRecord(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    run_id: str
    request: WorkflowRunRequest
    status: WorkflowRunStatus
    created_at: datetime
    started_at: datetime | None = None
    finished_at: datetime | None = None
    note: str | None = None
    executor_id: str | None = None
    """The durable executor that runs the run, one for each process."""
    is_cancel_requested: bool = False

    @property
    def state(self) -> WorkflowRunState:
        """A live run that a cancel waits on notes it, as ``running, cancel requested``."""
        if self.is_cancel_requested and not self.status.is_terminal:
            return WorkflowRunState(status=self.status, note=CANCEL_REQUESTED_NOTE)
        return WorkflowRunState(status=self.status, note=self.note)
