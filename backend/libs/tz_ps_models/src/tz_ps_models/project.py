from __future__ import annotations

from pydantic import ConfigDict, field_validator

from tz_ps_models.types import NamedModel, validate_addressable_name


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
        return validate_addressable_name(name)
