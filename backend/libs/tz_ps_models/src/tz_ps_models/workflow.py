from __future__ import annotations

from datetime import datetime
from typing import NamedTuple

from pydantic import BaseModel, ConfigDict

from tz_ps_models.types import StorableText
from tz_ps_models.version import VersionId


class WorkflowKey(NamedTuple):
    """The identity key for a stored workflow: (project, name). A NamedTuple, as
    ``NetworkKey`` is, so it is hashable and unpackable."""

    project: str
    name: str


class WorkflowCopiedFrom(BaseModel):
    """The version a copy's first version was copied from. Not ``CopiedFrom``, whose
    ``network`` field would name the wrong kind of record."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    project: str
    workflow: str
    version_id: VersionId


class WorkflowVersionInfo(BaseModel):
    """One version of a stored workflow. ``code_hash`` names the module in the object
    store, and is the hash a run of the same workflow writes, so a run and a version
    share one code object."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    version_id: VersionId
    version_number: int
    title: StorableText
    description: StorableText = ""
    created_at: datetime
    code_hash: str
    parent_version_id: VersionId | None = None

    author: StorableText | None = None
    """Who saved the version. Always None until the service has log-in: decision 9 of
    #1438."""

    restored_from: VersionId | None = None
    """The version a restore took this one's code from; None for every other write."""

    copied_from: WorkflowCopiedFrom | None = None
    """Set on a copy's first version alone."""


class WorkflowRecord(BaseModel):
    """A stored workflow read at one version.

    ``created_at`` belongs to the record and never moves; ``version`` is the version the
    record was read at.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")

    key: WorkflowKey
    created_at: datetime
    version: WorkflowVersionInfo
    version_count: int
    """How many versions the workflow has, whichever version it was read at."""


class WorkflowSave(BaseModel):
    """What a caller writes as a version. The warehouse never reads the code itself: the
    object store holds it under ``code_hash``."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    key: WorkflowKey
    code_hash: StorableText
    title: StorableText
    description: StorableText = ""
