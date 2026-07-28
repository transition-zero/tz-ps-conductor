from __future__ import annotations

from pydantic import ConfigDict

from tz_ps_models.types import NamedModel


class ProjectModel(NamedModel):
    """Metadata for a project: identity (``name``) and a free-text
    description, updated in place — unlike NetworkModel, a project carries
    no version history."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    description: str = ""
