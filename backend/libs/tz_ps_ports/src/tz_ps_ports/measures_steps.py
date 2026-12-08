"""An adapter checkpoints each step, so every value here is written down and read back:
anything added to one of these types has to survive that round trip.
"""

from __future__ import annotations

from typing import NamedTuple, Protocol


class MeasuresWritten(NamedTuple):
    project: str
    name: str
    measures: tuple[str, ...]
    """What the network's versions gained, each measure once; empty when they lacked none,
    or on a failure."""
    failure: str | None = None


class MeasuresSteps(Protocol):
    """The steps of the measures backfill, which gives each version that holds results the
    measures its framework declares and it lacks. A failure is retried once the solver's
    ``measures_revision`` or the measures its framework declares change.

    The job walks versions rather than runs, so a version an import authored gains its
    measures as one a solve authored does.
    """

    def list_networks_missing_measures(self) -> list[tuple[str, str]]:
        """The project and the name of each network holding a version that holds results
        and lacks a measure its framework declares, which no backfill failed to work out
        since the last such change."""
        ...

    def write_missing_measures(self, project: str, name: str) -> MeasuresWritten:
        """Work out each measure the network's versions lack, and add it to each version.

        Report a failure in ``MeasuresWritten.failure`` rather than raising it, so one
        network does not stop the backfill of the next, and record it on the version for
        each measure, so ``list_networks_missing_measures`` leaves the network out until
        the retry key changes. A repeat after it succeeded finds nothing missing and writes
        nothing.
        """
        ...
