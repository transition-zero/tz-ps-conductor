from __future__ import annotations

from datetime import datetime
from enum import StrEnum

from pydantic import BaseModel, ConfigDict

from tz_ps_models.version import VersionId


class ImportStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"


class ImportFailureReason(StrEnum):
    """Spelled as the problem slugs a refusal at submit uses, so a client matches one word
    whichever side of the job the import was refused on."""

    NETWORK_FILE_UNREADABLE = "network-file-unreadable"
    NETWORK_EXISTS = "network-exists"
    PROJECT_NOT_FOUND = "project-not-found"
    INVALID_NETWORK_VALUES = "invalid-network-values"
    DISPATCH_ERROR = "dispatch-error"
    UNKNOWN = "unknown"


class ImportOutcome(BaseModel):
    """``load_failure_reason`` holds a ``tz_ps_ports.LoadFailureReason`` value, as text
    because that vocabulary sits above this package."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    version_id: VersionId | None = None
    failure_reason: ImportFailureReason | None = None
    detail: str | None = None
    load_failure_reason: str | None = None

    @classmethod
    def build_success(cls, version_id: VersionId) -> ImportOutcome:
        return cls(version_id=version_id)

    @classmethod
    def build_failure(
        cls,
        failure_reason: ImportFailureReason,
        detail: str,
        *,
        load_failure_reason: str | None = None,
    ) -> ImportOutcome:
        return cls(
            failure_reason=failure_reason, detail=detail, load_failure_reason=load_failure_reason
        )

    @property
    def status(self) -> ImportStatus:
        return ImportStatus.FAILED if self.failure_reason is not None else ImportStatus.SUCCEEDED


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
    workflow_id: str | None = None
    started_at: datetime | None = None
    finished_at: datetime | None = None
    outcome: ImportOutcome | None = None
