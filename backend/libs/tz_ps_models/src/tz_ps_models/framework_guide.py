from __future__ import annotations

from pydantic import BaseModel, ConfigDict


class FrameworkGuide(BaseModel):
    """What a framework tells a modeller, or an agent acting for one, about working with its
    networks, by the workflow each note belongs to."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    docs_url: str | None = None
    editing: tuple[str, ...] = ()
    building: tuple[str, ...] = ()
    solving: tuple[str, ...] = ()
    importing: tuple[str, ...] = ()
