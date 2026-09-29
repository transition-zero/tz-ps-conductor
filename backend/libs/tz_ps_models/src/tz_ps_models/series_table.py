"""The long table a bulk series is handed over and stored as."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import NamedTuple

SERIES_COLUMNS = (
    "component_type",
    "component_name",
    "attribute",
    "timestep_index",
    "value",
)
"""One row per single number, in this column order.

A writer must emit every column, and a reader may rely on the order: it is what lets a
solver and a warehouse agree on a parquet file without either naming the other.
"""


class SeriesIdentity(NamedTuple):
    """The three columns that name one series, in the spelling storage uses.

    Here rather than in a writer for the reason ``SERIES_COLUMNS`` is: a package below
    records what two packages above it agree on.
    """

    component_type: str
    component_name: str
    attribute: str

    @property
    def identifier(self) -> str:
        return f"{self.component_type}.{self.component_name}.{self.attribute}"


@dataclass(frozen=True)
class SolvedSeriesFile:
    location: Path
