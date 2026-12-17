"""The numbers a run holds of its own, which a client reads without working anything out.

A fact's ``name`` is published: a view's metric panel stores it. Facts are added over
time, so a reader finds one by its name and ignores one it does not know.
"""

from __future__ import annotations

import math

from pydantic import BaseModel, ConfigDict

from tz_ps_models.job import JobStatus
from tz_ps_models.types import ExtendedFloat

OBJECTIVE_FACT = "objective"
SOLVE_SECONDS_FACT = "solve_seconds"


class RunFact(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    name: str
    label: str
    value: float | None
    unit: str | None
    description: str


def build_run_facts(
    status: JobStatus, objective: ExtendedFloat | None, solve_seconds: float | None
) -> tuple[RunFact, ...]:
    """None until the run's latest attempt has succeeded. A value no number can hold reads
    as None."""
    if status is not JobStatus.SUCCEEDED:
        return ()
    return (
        RunFact(
            name=OBJECTIVE_FACT,
            label="Objective",
            value=_as_finite(objective),
            unit=None,
            description=(
                "The objective the solve reached, with the objective constant included. A "
                "run that set include_objective_constant itself, and reached its outcome "
                "before Conductor added the two, holds the stored objective alone."
            ),
        ),
        RunFact(
            name=SOLVE_SECONDS_FACT,
            label="Solve time",
            value=solve_seconds,
            unit="s",
            description="How long the solver took.",
        ),
    )


def _as_finite(value: ExtendedFloat | None) -> float | None:
    if isinstance(value, int | float) and math.isfinite(value):
        return float(value)
    return None
