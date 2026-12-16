from __future__ import annotations

from pydantic import BaseModel, ConfigDict


class WarehouseSettings(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, hide_input_in_errors=True)
