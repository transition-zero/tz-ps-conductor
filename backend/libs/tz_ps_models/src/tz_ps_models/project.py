from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, ConfigDict, field_validator

from tz_ps_models.types import NamedModel, require_addressable_name

UNASSIGNED_PROJECT_TOKEN = "_unassigned"
"""The name HTTP addresses the reserved unassigned project by. Refused as a project
name so exactly one project answers to it: the one stored under the empty name."""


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

    description: str = ""

    @field_validator("name")
    @classmethod
    def _validate_name(cls, name: str) -> str:
        if name == "":
            return name
        if name.strip() != name:
            if name.strip() == "":
                raise ValueError("name must be non-empty")
            raise ValueError(f"name {name!r} has leading/trailing whitespace")
        if name == UNASSIGNED_PROJECT_TOKEN:
            raise ValueError(f"name {name!r} is reserved for the unassigned project")
        return require_addressable_name(name)


class ProjectRecord(BaseModel):
    """A stored project's record-level facts.

    ``created_at`` belongs to the record and never moves; ``update`` moves
    ``updated_at`` only.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")

    project: ProjectModel
    created_at: datetime
    updated_at: datetime
