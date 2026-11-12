from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict

from tz_ps_models.object_key import ObjectKey
from tz_ps_models.types import StorableText, normalise_storable_text
from tz_ps_models.version import VersionId


class ExportStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"


class ExportFailureReason(StrEnum):
    """Spelled as the problem slugs a refusal at submit uses, so a client matches one word
    whichever side of the job the export was refused on."""

    PROJECT_NOT_FOUND = "project-not-found"
    NETWORK_NOT_FOUND = "network-not-found"
    VERSION_NOT_FOUND = "version-not-found"
    UNKNOWN_FILE_FORMAT = "unknown-file-format"
    NETWORK_FILE_UNWRITABLE = "network-file-unwritable"
    OUT_OF_MEMORY = "out-of-memory"
    DISPATCH_ERROR = "dispatch-error"
    UNKNOWN = "unknown"


class ExportOutcome(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    file_key: ObjectKey | None = None
    failure_reason: ExportFailureReason | None = None
    # Not StorableText: a refused detail, which can quote the writer's error, would lose
    # the outcome.
    detail: Annotated[str, AfterValidator(normalise_storable_text)] | None = None

    @classmethod
    def build_success(cls, file_key: ObjectKey) -> ExportOutcome:
        return cls(file_key=file_key)

    @classmethod
    def build_failure(cls, failure_reason: ExportFailureReason, detail: str) -> ExportOutcome:
        return cls(failure_reason=failure_reason, detail=detail)

    @property
    def status(self) -> ExportStatus:
        return ExportStatus.FAILED if self.failure_reason is not None else ExportStatus.SUCCEEDED


class ExportRequest(BaseModel):
    """``file_name`` is the name the download offers: the network's name with the format's
    file extension."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    project: StorableText
    name: StorableText
    version_id: VersionId
    framework: StorableText
    format: StorableText
    file_name: StorableText


class NetworkExport(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    export_id: str
    request: ExportRequest
    status: ExportStatus
    created_at: datetime
    workflow_id: str | None = None
    started_at: datetime | None = None
    finished_at: datetime | None = None
    outcome: ExportOutcome | None = None
