"""The contract's ``created_at``/``network_id`` are omitted rather than faked: a Job has
no timestamp and there is no network resource yet."""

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
    # NetworkRef is served as-is: it is a pointer to a network and version, so there is
    # nothing to translate and no internal field a copy would need to hold back.
    network: NetworkRef | None = None


class RunResults(BaseModel):
    """``snapshots``/``outputs`` are placeholders; series mapping is out of scope."""

    run_id: str
    objective: float
    snapshots: list[str] = Field(default_factory=list)
    outputs: dict[str, object] = Field(default_factory=dict)
