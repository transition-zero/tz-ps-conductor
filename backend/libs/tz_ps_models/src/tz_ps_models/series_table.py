"""The long table a bulk series is handed over and stored as."""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from typing import TYPE_CHECKING, NamedTuple

from tz_ps_models.errors import InvalidTimestepWindowError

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
class SeriesSummary:
    """``minimum``, ``maximum``, ``mean`` and ``total`` count only the finite values, and
    are None when the series holds none."""

    length: int
    non_finite_count: int
    minimum: float | None
    maximum: float | None
    mean: float | None
    total: float | None


@dataclass(frozen=True)
class SeriesIndex:
    """The series one read names, and the record of the version they came from. Each
    length is the series' own, whatever window the read kept."""

    record: NetworkRecord
    series: tuple[HeldSeries, ...]


class TimestepWindow(NamedTuple):
    """The timestep indexes a read keeps, half-open: ``stop`` is exclusive, and None
    reaches the end of the axis."""

    start: int = 0
    stop: int | None = None

    @property
    def is_whole_axis(self) -> bool:
        return self.start == 0 and self.stop is None

    def validate_bounds(self) -> None:
        """A negative start reads as an offset from the end in Python but not in SQL, so
        the two storage backends would answer different numbers for one."""
        if self.start < 0 or (self.stop is not None and self.stop < self.start):
            raise InvalidTimestepWindowError(
                f"a timestep window runs from a start of 0 or more to a stop of at least "
                f"the start; this one runs {self.start} to {self.stop}"
            )


WHOLE_AXIS = TimestepWindow()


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

    def __post_init__(self) -> None:
        self.window.validate_bounds()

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


@dataclass(frozen=True)
class SeriesItem:
    """One series as the item route addresses it, by the url token the framework declares
    rather than the component type storage keys it by."""

    url_token: str
    attribute: str
    component_name: str


@dataclass(frozen=True)
class SeriesValueDifference:
    """One series two versions both hold, with a value that differs at one timestep or
    more. Each index counts from the start of the window the two reads share."""

    item: SeriesItem
    changed_count: int
    first_changed_index: int
    last_changed_index: int
    max_absolute_difference: float | None
    """The largest absolute difference over timesteps with two finite values, or None
    when no timestep holds two."""

    mean_difference: float | None
    """The mean of the second version's value less the first's over timesteps with two
    finite values, or None when no timestep holds two."""
