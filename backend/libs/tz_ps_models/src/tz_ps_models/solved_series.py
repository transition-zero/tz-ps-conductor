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

``coordinates`` is ``Parameter.coordinates_key`` - compact JSON with sorted keys - or the
empty string at no coordinates. A flatter spelling is not injective, and two coordinate
sets that collide store as one series that no read can take apart again.
"""


@dataclass(frozen=True)
class SolvedSeriesSet:
    location: Path
