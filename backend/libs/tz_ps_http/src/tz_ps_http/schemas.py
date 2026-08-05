from __future__ import annotations

from enum import StrEnum

from pydantic import BaseModel, Field
from tz_ps_models import NetworkRef


class RunStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELLED = "cancelled"


class Run(BaseModel):
    id: str
    status: RunStatus
    error: str | None = None
    network: NetworkRef | None = None


class RunResults(BaseModel):
    run_id: str
    objective: float
    snapshots: list[str] = Field(default_factory=list)
    outputs: dict[str, object] = Field(default_factory=dict)
