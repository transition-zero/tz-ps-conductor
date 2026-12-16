from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime
from enum import StrEnum
from typing import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict, model_validator

from tz_ps_models.network_import import (
    LocatedMessage,
    WordsBeyondTheCap,
    build_message_text,
    build_sentence,
)
from tz_ps_models.object_key import ObjectKey
from tz_ps_models.types import StorableText, normalise_storable_text, validate_storable_text
from tz_ps_models.version import VersionId


class ExportStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELLED = "cancelled"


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


_UNRESOLVED_CONSTRAINT = "constraint-unresolved"
_UNDATED_TIMESTEPS = "timesteps-undated"

# Where a constraint sits in a file, as a file reader locates one.
_CONSTRAINTS = "constraints"
_EXPRESSION = "expression"

_CORRECT_THE_CONSTRAINT = (
    "Correct the constraint, or take it off the network, then export it again."
)
_DATE_THE_TIMESTEPS = "Give each timestep a date, then export the network again."
_CORRECT_THESE_FIRST = (
    "Correct the problems listed here, then export the network again to see the rest."
)

EXPORT_WORDS_BEYOND_THE_CAP = WordsBeyondTheCap("the network", _CORRECT_THESE_FIRST)


def build_unresolved_constraint_problem(name: str, diagnosis: str) -> LocatedMessage:
    return LocatedMessage(
        type=_UNRESOLVED_CONSTRAINT,
        component_type=_CONSTRAINTS,
        name=name,
        attribute=_EXPRESSION,
        message=build_message_text(build_sentence(diagnosis), _CORRECT_THE_CONSTRAINT),
    )


def build_undated_timesteps_problem(diagnosis: str) -> LocatedMessage:
    """A time axis a format can only write as dates. It names no place in the network,
    because the axis belongs to the whole of it."""
    return LocatedMessage(
        type=_UNDATED_TIMESTEPS,
        message=build_message_text(build_sentence(diagnosis), _DATE_THE_TIMESTEPS),
    )


class ExportOutcome(BaseModel):
    """``problems`` holds one message for each place in the network the writer refused,
    and is empty where the writer located none."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    file_key: ObjectKey | None = None
    failure_reason: ExportFailureReason | None = None
    # Not StorableText: a refused detail, which can quote the writer's error, would lose
    # the outcome.
    detail: Annotated[str, AfterValidator(normalise_storable_text)] | None = None
    problems: tuple[LocatedMessage, ...] = ()

    @model_validator(mode="after")
    def _validate_one_shape(self) -> ExportOutcome:
        # The export store reads back only these two shapes.
        is_failure = self.failure_reason is not None and self.detail is not None
        is_success = self.failure_reason is None and self.detail is None and not self.problems
        if (self.file_key is None and is_failure) or (self.file_key is not None and is_success):
            return self
        raise ValueError(
            "an export outcome holds a file_key alone, or a failure_reason with a detail"
        )

    @classmethod
    def build_success(cls, file_key: ObjectKey) -> ExportOutcome:
        return cls(file_key=file_key)

    @classmethod
    def build_failure(
        cls,
        failure_reason: ExportFailureReason,
        detail: str,
        *,
        problems: Sequence[LocatedMessage] = (),
    ) -> ExportOutcome:
        return cls(failure_reason=failure_reason, detail=detail, problems=tuple(problems))

    @property
    def status(self) -> ExportStatus:
        return ExportStatus.FAILED if self.failure_reason is not None else ExportStatus.SUCCEEDED


class ExportRequest(BaseModel):
    """``file_name`` is the name the download offers: the one the caller gave, or the
    network's name with the format's file extension."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    project: StorableText
    name: StorableText
    version_id: Annotated[VersionId, AfterValidator(validate_storable_text)]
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
