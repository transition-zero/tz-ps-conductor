from __future__ import annotations

from pydantic import BaseModel, ConfigDict

from tz_ps_models.network import NetworkModel


class SolveResult(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    network: NetworkModel
    objective: float
