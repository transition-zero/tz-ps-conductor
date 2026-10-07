"""What a search across networks and versions asks, and what it answers."""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum

from pydantic import BaseModel, ConfigDict

from tz_ps_models.network import NetworkKey
from tz_ps_models.version import VersionId, VersionInfo


class Comparison(StrEnum):
    EQUAL = "equal"
    LESS = "less"
    LESS_OR_EQUAL = "less_or_equal"
    GREATER = "greater"
    GREATER_OR_EQUAL = "greater_or_equal"


class SeriesMeasure(StrEnum):
    TOTAL = "total"
    MINIMUM = "minimum"
    MAXIMUM = "maximum"


@dataclass(frozen=True)
class ValueCondition:
    """One attribute's scalar or constant, compared with ``value``. A number compares
    with a number, a text with a text in byte order, and a boolean with a boolean; an
    entry of a component's ``unmapped`` never matches."""

    attribute: str
    comparison: Comparison
    value: float | str | bool
    component_type: str | None = None


@dataclass(frozen=True)
class SeriesCondition:
    """One attribute's series, by its total, its lowest or its highest number."""

    attribute: str
    measure: SeriesMeasure
    comparison: Comparison
    number: float
    component_type: str | None = None


@dataclass(frozen=True)
class TimeSpan:
    """Matches a version that holds a timestep from ``start`` to ``end``, both included,
    compared as text in byte order, so ISO 8601 timesteps compare in time order."""

    start: str
    end: str


@dataclass(frozen=True)
class VersionQuery:
    """Every field given narrows the answer. A version matches a condition when one of its
    values matches it; two conditions can match two different components."""

    project: str | None = None
    framework_name: str | None = None
    time_span: TimeSpan | None = None
    bus_names: frozenset[str] | None = None
    """The exact set of the version's ``Bus`` names, neither more nor fewer."""
    conditions: tuple[ValueCondition | SeriesCondition, ...] = ()


@dataclass(frozen=True)
class EdgeQuery:
    """The edges of one version whose ``bus0`` and ``bus1`` are both in ``bus_names``; the
    current version when ``version_id`` is None."""

    key: NetworkKey
    bus_names: frozenset[str]
    version_id: VersionId | None = None


class VersionMatch(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    key: NetworkKey
    version: VersionInfo


class Edge(BaseModel):
    """A component that holds both a ``bus0`` and a ``bus1``."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    component_type: str
    name: str
    bus0: str
    bus1: str
