"""The long table a bulk series is handed over and stored as."""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from typing import TYPE_CHECKING, NamedTuple

if TYPE_CHECKING:
    from tz_ps_models.network import NetworkRecord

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


class HeldSeries(NamedTuple):
    identity: SeriesIdentity
    length: int


@dataclass(frozen=True)
class SeriesIndex:
    """The input series, or the output series, one version holds, and that version's
    record. Each length is the series' own, whatever window a read kept."""

    record: NetworkRecord
    series: tuple[HeldSeries, ...]


class TimestepWindow(NamedTuple):
    """The timestep indexes a read keeps, half-open: ``stop`` is exclusive, and None
    reaches the end of the axis. A caller resolves the pair, so ``start`` is not negative
    and ``stop`` is not below it."""

    start: int = 0
    stop: int | None = None

    @property
    def is_whole_axis(self) -> bool:
        return self.start == 0 and self.stop is None


WHOLE_AXIS = TimestepWindow()
"""The window that keeps every timestep, the default of every read."""


class SeriesAggregate(StrEnum):
    """One number worked out from every value of one series."""

    MEAN = "mean"
    MIN = "min"
    MAX = "max"


@dataclass(frozen=True)
class SeriesAggregates:
    """The aggregates asked for over each input series one version holds, worked out from
    the stored values."""

    record: NetworkRecord
    aggregates: dict[SeriesIdentity, dict[SeriesAggregate, float | None]]


@dataclass(frozen=True)
class SeriesSelection:
    """Which series a read keeps, and which of their timesteps. An empty set keeps every
    value of that column, and the three sets AND together. A component type matches whatever
    its case and its surrounding whitespace."""

    component_types: frozenset[str] = frozenset()
    attributes: frozenset[str] = frozenset()
    component_names: frozenset[str] = frozenset()
    includes_results: bool = False
    """Whether a read keeps the series a solve wrote as well as the inputs."""

    start: int = 0
    stop: int | None = None
    """The timestep indexes a read keeps, as ``TimestepWindow`` holds them. The default
    pair keeps every timestep."""

    @property
    def window(self) -> TimestepWindow:
        return TimestepWindow(self.start, self.stop)

    def is_selected(self, identity: SeriesIdentity) -> bool:
        return (
            _is_kept(self.attributes, identity.attribute)
            and _is_kept(self.component_names, identity.component_name)
            and self.is_type_selected(identity.component_type)
        )

    def is_type_selected(self, component_type: str) -> bool:
        return _is_kept(
            frozenset(_normalise_component_type(name) for name in self.component_types),
            _normalise_component_type(component_type),
        )


def _normalise_component_type(component_type: str) -> str:
    return component_type.strip().lower()


def _is_kept(wanted: frozenset[str], value: str) -> bool:
    return not wanted or value in wanted


@dataclass(frozen=True)
class SolvedSeriesFile:
    location: Path
