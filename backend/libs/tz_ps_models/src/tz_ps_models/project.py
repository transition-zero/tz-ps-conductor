from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, ConfigDict, field_validator

from tz_ps_models.types import NamedModel, StorableText, validate_addressable_name

UNASSIGNED_PROJECT_TOKEN = "_unassigned"
"""The name HTTP addresses the reserved project by; refused so only one project answers to it."""


def serialize_project_name(name: str) -> str:
    return UNASSIGNED_PROJECT_TOKEN if name == "" else name


class ProjectModel(NamedModel):
    """Metadata for a project: identity (``name``) and a free-text
    description, updated in place — unlike NetworkModel, a project carries
    no version history.

    Unlike NamedModel's other subclasses, ``name`` may be the empty string:
    the reserved "unassigned" project that a warehouse adapter can treat as
    always existing (see tz_ps_datawarehouse's JSON adapter). Every other
    name still follows NamedModel's non-empty, non-whitespace-padded rule,
    and must also fit in a URL path segment: a project is addressed by name.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")

    description: StorableText = ""

    @field_validator("name")
    @classmethod
    def _validate_name(cls, name: str) -> str:
        return validate_project_name(name)


def validate_project_name(name: str) -> str:
    if name == "":
        return name
    if name.strip() != name:
        if name.strip() == "":
            raise ValueError("name must be non-empty")
        raise ValueError(f"name {name!r} has leading/trailing whitespace")
    if name == UNASSIGNED_PROJECT_TOKEN:
        raise ValueError(f"name {name!r} is reserved for the unassigned project")
    return validate_addressable_name(name)


class ProjectRecord(BaseModel):
    """``network_count`` and ``last_updated_at`` are read with the record and do not move
    after a later network save. ``last_updated_at`` is the later of ``updated_at`` and the
    newest ``updated_at`` of the project's networks."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    project: ProjectModel
    created_at: datetime
    updated_at: datetime
    network_count: int
    last_updated_at: datetime


class ProjectAlias(BaseModel):
    """``renamed_at`` tells a run solved under ``old_name`` before the rename from one
    under a later project that reused the name."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    old_name: str
    new_name: str
    renamed_at: datetime


class NetworkAlias(BaseModel):
    """A rename within ``project``, named as the project was called when it ran; a
    later project rename does not rewrite it."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    project: str
    old_name: str
    new_name: str
    renamed_at: datetime
