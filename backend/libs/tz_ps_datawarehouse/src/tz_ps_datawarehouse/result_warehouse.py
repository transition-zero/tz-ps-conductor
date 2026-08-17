"""The ResultWarehouse outbound (driven) port: what one run produced, keyed by run id."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Protocol

from pydantic import BaseModel, ConfigDict
from tz_ps_models import ComponentKey, ExtendedFloat, Parameter, RecordResult, RunId, RunResult


class ResultParameterQuery(BaseModel):
    """One run, one output attribute, coordinate filters and a time window. Every chart
    request reduces to this."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    run_id: RunId
    attribute: str
    coordinates: Mapping[str, str] = {}
    """Subset match: a parameter holding these coordinates and any others still
    matches, and an empty mapping matches every parameter."""

    start: int | None = None
    """Timestep index, inclusive. An index rather than a label, because a network's
    timesteps are opaque strings that would need a lookup and would not order
    reliably."""

    end: int | None = None
    """Timestep index, exclusive."""


class ResultWarehouse(Protocol):
    def put(self, run_id: RunId, results: RunResult) -> RecordResult:
        """Store everything one run produced, once.

        APPLIED when written; DUPLICATE when this run already has results, which is
        what a redelivered completion looks like and is not a fault. An interrupted
        write must leave the previous state, not a half-stored run.
        """
        ...

    def get(self, run_id: RunId) -> RunResult:
        """Everything one run produced. Bulk export only, never a chart.

        Raises UnknownResultError if absent.
        """
        ...

    def exists(self, run_id: RunId) -> bool: ...

    def attribute(self, run_id: RunId, name: str) -> ExtendedFloat:
        """One run-level number. Must not read any series.

        Raises UnknownResultError if the run has no results, and
        UnknownAttributeError if it produced no such attribute.
        """
        ...

    def timesteps(self, run_id: RunId) -> tuple[str, ...]:
        """The labels the run's values are indexed by. Must not read any series."""
        ...

    def result_parameters(
        self, query: ResultParameterQuery
    ) -> Mapping[ComponentKey, tuple[Parameter, ...]]:
        """The matching parameters, keyed by the component each belongs to.

        A Parameter carries no component identity, because inside a network the owning
        component supplies it; a result set has no owning component object, so the
        grouping happens here. It is also the shape a chart wants, one series per
        component.
        """
        ...
