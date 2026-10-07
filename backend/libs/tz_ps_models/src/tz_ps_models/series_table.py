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
class SeriesSelection:
    """Which series a read keeps. An empty set keeps every value of that column, and the
    three sets AND together. A component type matches whatever its case."""

    component_types: frozenset[str] = frozenset()
    attributes: frozenset[str] = frozenset()
    component_names: frozenset[str] = frozenset()

    def is_selected(self, identity: SeriesIdentity) -> bool:
        return (
            _is_kept(self.attributes, identity.attribute)
            and _is_kept(self.component_names, identity.component_name)
            and _is_kept(
                frozenset(name.lower() for name in self.component_types),
                identity.component_type.lower(),
            )
        )


def _is_kept(wanted: frozenset[str], value: str) -> bool:
    return not wanted or value in wanted


@dataclass(frozen=True)
class SolvedSeriesFile:
    location: Path
