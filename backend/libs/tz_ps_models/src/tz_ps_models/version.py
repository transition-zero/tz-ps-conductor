from __future__ import annotations

from datetime import datetime
from typing import NewType

from pydantic import BaseModel, ConfigDict

from tz_ps_models.types import RunId

VersionId = NewType("VersionId", str)


class VersionInfo(BaseModel):
    """Metadata for one saved version of a network: identity, a title/description
    (like a commit message), and when it was recorded."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    version_id: VersionId
    version_number: int
    title: str
    description: str = ""
    created_at: datetime
    parent_version_id: VersionId | None = None

    authoring_run_id: RunId | None = None
    """The run that wrote this version, or None when a person saved it."""
