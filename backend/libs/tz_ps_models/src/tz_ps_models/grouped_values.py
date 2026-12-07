from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from enum import StrEnum

from tz_ps_models.expressions import FilterOperator
from tz_ps_models.version import VersionId

TIME_KEY = "time"


MAXIMUM_EXPRESSIONS = 24
"""How many formulas one query answers side by side, and so how many columns a table holds."""


class Aggregate(StrEnum):
    SUM = "sum"
    MEAN = "mean"
    MAX = "max"
    MIN = "min"
    COUNT = "count"


class OverTime(StrEnum):
    SUM = "sum"
    MEAN = "mean"


@dataclass(frozen=True)
class TimeWindow:
    offset: int = 0
    limit: int | None = None
    """None runs to the end of the period."""
    bucket_starts: tuple[int, ...] | None = None
    """Snapshot indexes, the first equal to ``offset``; None is one bucket per snapshot."""


@dataclass(frozen=True)
class GroupLimit:
    count: int
    other: bool = False


class FilterMatch(StrEnum):
    ALL = "all"
    ANY = "any"


@dataclass(frozen=True)
class FilterCondition:
    """``key`` is an attribute, or one step through a reference, as ``bus.country``.
    ``values`` are spelt as a group key's values are; a comparison holds one number."""

    key: str
    operator: FilterOperator
    values: tuple[str | None, ...]


@dataclass(frozen=True)
class ValueFilter:
    """No conditions keeps every component of ``component_type``."""

    component_type: str
    match: FilterMatch = FilterMatch.ALL
    conditions: tuple[FilterCondition, ...] = ()


@dataclass(frozen=True)
class ValueQuery:
    """``group_by`` holds ``TIME_KEY`` first only. ``limits`` names only keys of ``group_by``
    other than ``TIME_KEY``, and ``split_by_sign`` needs ``Aggregate.SUM``. ``expression``
    may be empty only for ``Aggregate.COUNT`` of a ``filter``, and where ``expressions``
    holds two to ``MAXIMUM_EXPRESSIONS`` formulas in its place, each answered as one of
    ``GroupedValues.columns``.

    ``page_conditions`` name no component type: each applies to every type the formula
    reads that holds its key, beside ``filter``.

    ``component_types``, where it names any, keeps a measure called with no selection to
    those types, and takes no ``filter``."""

    expression: str = ""
    group_by: tuple[str, ...] = ()
    aggregate: Aggregate = Aggregate.SUM
    over_time: OverTime | None = None
    time: TimeWindow = TimeWindow()
    limits: Mapping[str, GroupLimit] = field(default_factory=dict)
    split_by_sign: bool = False
    filter: ValueFilter | None = None
    page_conditions: tuple[FilterCondition, ...] = ()
    expressions: tuple[str, ...] = ()
    component_types: tuple[str, ...] = ()


@dataclass(frozen=True)
class ReducedTime:
    offset: int
    limit: int
    reduced_by: OverTime
    starts: tuple[int, ...] | None


@dataclass(frozen=True)
class GroupKey:
    by: str
    values: tuple[str | None, ...]
    total: int
    has_other: bool


@dataclass(frozen=True)
class GroupedSeries:
    groups: tuple[int, ...]
    values: tuple[float | None, ...]
    negative: tuple[float | None, ...] | None = None


@dataclass(frozen=True)
class GroupedColumn:
    expression: str
    unit: str | None
    component_types: tuple[str, ...]
    series: tuple[GroupedSeries, ...]
    time: ReducedTime | None


@dataclass(frozen=True)
class GroupedValues:
    version_id: VersionId
    results_run_id: str | None
    expression: str
    unit: str | None
    varies_over_time: bool
    component_types: tuple[str, ...]
    aggregate: Aggregate
    time: ReducedTime | None
    keys: tuple[GroupKey, ...]
    series: tuple[GroupedSeries, ...]
    ignored_page_keys: tuple[str, ...] = ()
    """The keys of the query's page conditions left out for at least one type the formula
    reads, sorted."""
    columns: tuple[GroupedColumn, ...] = ()
    """One for each of the query's ``expressions``, over ``keys``; empty for one formula."""
