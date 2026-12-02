"""An adapter checkpoints each step, so every value here is written down and read back:
anything added to one of these types has to survive that round trip.
"""

from __future__ import annotations

from typing import NamedTuple, Protocol


class FiguresWritten(NamedTuple):
    project: str
    name: str
    figure_count: int
    """How many figures the network's versions gained; 0 when they lacked none, or on a
    failure. A count, where ``MeasuresWritten.measures`` beside it holds the names."""
    failure: str | None = None


class FiguresSteps(Protocol):
    """The steps of the figures filling job, which gives each stored version the headline
    figures its framework provides and the write could not work out (#2801)."""

    def list_networks_missing_figures(self) -> list[tuple[str, str]]:
        """The project and the name of each network holding a version that answers a figure
        its framework provides with neither a value nor the marker of its own expression."""
        ...

    def write_missing_figures(self, project: str, name: str) -> FiguresWritten:
        """Work out each figure the network's versions lack, and store it on each version.

        Report a failure in ``FiguresWritten.failure`` rather than raising it, so one
        network does not stop the job on the next. A figure this cannot work out is stored
        as "not worked out" under its own expression's hash, so a repeat leaves it alone
        until that expression moves.
        """
        ...
