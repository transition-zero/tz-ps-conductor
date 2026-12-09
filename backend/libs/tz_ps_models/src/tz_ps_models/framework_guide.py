from __future__ import annotations

from collections.abc import Mapping

from pydantic import BaseModel, ConfigDict


class FrameworkGuide(BaseModel):
    """What a framework tells a modeller, or an agent acting for one, about working with its
    networks. ``notes`` is keyed by the name of a workflow, such as ``building``; a reader
    takes the keys it knows and ignores the rest."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    docs_url: str | None = None
    notes: Mapping[str, tuple[str, ...]] = {}
