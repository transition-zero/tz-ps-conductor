from __future__ import annotations

from pydantic import BaseModel, ConfigDict

from tz_ps_models.component_selection import TypeColumns


class MapDescription(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    layers: tuple[TypeColumns, ...]
