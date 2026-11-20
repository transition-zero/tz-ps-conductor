"""The solver's output, kept per attempt at a job."""

from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import NamedTuple

from pydantic import BaseModel, ConfigDict, field_validator

from tz_ps_models.types import normalise_storable_text


class LogSource(StrEnum):
    SOLVER = "solver"
    PYPSA = "pypsa"
    LINOPY = "linopy"
    # A line Conductor writes itself: the solve call a solver makes, a restart, or the
    # lines the cap dropped.
    CONDUCTOR = "conductor"

    @classmethod
    def _missing_(cls, value: object) -> LogSource | None:
        # Lines stored before the rename say `composer`.
        return cls.CONDUCTOR if value == "composer" else None


class JobAttempt(NamedTuple):
    """``attempt`` counts from 1 within one job: a transient retry is the next attempt at
    the same job, and a recovered step repeats the attempt it was on. ``restart`` counts
    those repeats."""

    job_id: str
    attempt: int
    restart: int = 0


class LogLine(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    at: datetime
    source: LogSource
    text: str

    @field_validator("text")
    @classmethod
    def _normalise_text(cls, text: str) -> str:
        """A solver may write any character, and PostgreSQL cannot store the NUL character."""
        return normalise_storable_text(text)


class RunLogLine(BaseModel):
    """``seq`` rises with every line written to the store, so it is a cursor across a
    run's attempts and across a restart. The cap's marker is the one line that changes:
    it takes the ``seq`` of the first line it dropped and its count is updated in place,
    so a reader already past it does not see the final count."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    seq: int
    at: datetime
    source: LogSource
    text: str


class RunLog(BaseModel):
    """``attempt`` is None when the run has written no line yet."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    attempt: JobAttempt | None
    lines: list[RunLogLine]
