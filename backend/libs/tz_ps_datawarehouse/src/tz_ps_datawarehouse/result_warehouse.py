"""The ResultWarehouse outbound (driven) port: what one run produced, keyed by run id."""

from __future__ import annotations

from typing import Protocol

from tz_ps_models import ExtendedFloat, RecordResult, RunId, RunResult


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
