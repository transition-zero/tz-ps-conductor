"""The long table a bulk series is handed over and stored as."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

SERIES_COLUMNS = (
    "component_type",
    "component_name",
    "attribute",
    "coordinates",
    "timestep_index",
    "value",
)
"""One row per single number, in this column order.

A writer must emit every column, and a reader may rely on the order: it is what lets a
solver and a warehouse agree on a parquet file without either naming the other.
"""


@dataclass(frozen=True)
class SolvedSeriesSet:
    """A directory of parquet, one row per solved number, columns in SERIES_COLUMNS
    order.

    Parquet is the contract; a writer is not. A reader reads the directory and never
    asks which tool wrote it, so a solver may produce these files any way it likes.

    The type exists rather than a bare Path because the type states that contract.
    """

    location: Path
