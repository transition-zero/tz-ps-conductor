"""An adapter checkpoints each step, so every value here is written down and read back:
anything added to one of these types has to survive that round trip.
"""

from __future__ import annotations

from typing import NamedTuple, Protocol


class MeasuresWritten(NamedTuple):
    run_id: str
    measures: tuple[str, ...]
    """What the run's version gained; empty when it lacked none, or on a failure."""
    failure: str | None = None


class MeasuresSteps(Protocol):
    """The steps of the measures backfill, which gives each run the measures its framework
    declares and its version lacks. A failure is retried once the solver's
    ``measures_revision`` or the measures its framework declares change."""

    def list_runs_missing_measures(self) -> list[str]:
        """Each succeeded run whose version lacks a measure its framework declares that no
        backfill failed to work out since the last such change."""
        ...

    def write_missing_measures(self, run_id: str) -> MeasuresWritten:
        """Work out only the measures the run's version lacks, and add them to it.

        Report a failure in ``MeasuresWritten.failure`` rather than raising it, so one run
        does not stop the backfill of the next, and record it on the run's version for each
        measure, so ``list_runs_missing_measures`` leaves the run out until the retry key
        changes. A repeat after it succeeded finds nothing missing and writes nothing.
        """
        ...
