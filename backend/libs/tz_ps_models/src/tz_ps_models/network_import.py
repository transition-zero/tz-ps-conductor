from __future__ import annotations

from datetime import datetime
from enum import StrEnum

from pydantic import BaseModel, ConfigDict


class ImportStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"


class ImportRequest(BaseModel):
    """``file_name`` is the name the file was uploaded under, which only titles the
    version; ``staged_file`` is the name it waits under in the import staging directory."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    project: str
    name: str
    framework: str
    file_name: str
    staged_file: str
    title: str | None = None
    description: str | None = None


class NetworkImport(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    import_id: str
    request: ImportRequest
    status: ImportStatus
    created_at: datetime
