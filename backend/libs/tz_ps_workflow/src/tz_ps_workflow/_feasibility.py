from __future__ import annotations

from pydantic import BaseModel, ConfigDict


class FeasibilityReport(BaseModel):
    """A step output that says whether its solve was feasible. The engine records a step
    that answers one with ``is_feasible`` False as infeasible, with ``detail`` as the
    reason."""

    model_config = ConfigDict(frozen=True, arbitrary_types_allowed=True)

    is_feasible: bool
    detail: str | None
