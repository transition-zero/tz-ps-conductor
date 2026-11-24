"""One value of one component type, grouped by up to three keys, combined across the
components of each group and reduced over time. Each name is for the data, never for what
draws it (decision 31 of docs/specs/2026-11-23-chart-query-design.md)."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from enum import StrEnum

TIME_KEY = "time"


class QueriedValueKind(StrEnum):
    ATTRIBUTE = "attribute"
    MEASURE = "measure"


class ValueAggregate(StrEnum):
    SUM = "sum"
    MEAN = "mean"
    MAX = "max"
    MIN = "min"


class TimeReduction(StrEnum):
    BUCKETS = "buckets"
    M4 = "m4"


class TimeReducedBy(StrEnum):
    SUM = "sum"
    MEAN = "mean"
    M4 = "m4"


@dataclass(frozen=True)
class QueriedValue:
    kind: QueriedValueKind
    name: str


@dataclass(frozen=True)
class GroupLimit:
    count: int
    other: bool = False


@dataclass(frozen=True)
class ValueTimeQuery:
    offset: int = 0
    limit: int | None = None
    reduce: TimeReduction = TimeReduction.BUCKETS
    bucket_starts: tuple[int, ...] | None = None
    max_points: int | None = None


@dataclass(frozen=True)
class ValueQuery:
    """``component_type`` is the type's name, not its url token. A key of ``group_by``,
    ``filters`` or ``limits`` is ``TIME_KEY``, ``COMPONENT_KEY`` or a field a component
    holds as one text or yes/no value; a component without it groups under None.

    ``default`` is the number a component that states no value holds: the registry's
    default, or None where it gives no number, and the component then holds no value.
    ``key_defaults`` is, by key, the text a component that states no key groups under;
    a key it leaves out groups such a component under None. The caller fills these from
    the framework's registry, with ``varies_over_time``, ``time_weighting`` and
    ``is_weighted``."""

    component_type: str
    value: QueriedValue
    group_by: tuple[str, ...]
    aggregate: ValueAggregate = ValueAggregate.SUM
    filters: Mapping[str, frozenset[str]] = field(default_factory=dict)
    time: ValueTimeQuery = ValueTimeQuery()
    limits: Mapping[str, GroupLimit] = field(default_factory=dict)
    split_by_sign: bool = False
    default: float | None = None
    key_defaults: Mapping[str, str] = field(default_factory=dict)
    varies_over_time: bool = False
    time_weighting: str | None = None
    """The snapshot weighting a weighted mean over time takes, or None to count each
    snapshot 1."""
    is_weighted: bool = False
    """Whether the stored numbers carry the weighting already, so they sum over time
    rather than take their weighted mean."""


@dataclass(frozen=True)
class GroupKeyValues:
    by: str
    values: tuple[str | None, ...]
    """The groups kept, largest first by the sum of their absolute values."""
    total: int
    """How many groups there were before the limit."""
    has_other: bool
    """Other follows ``values``, at the index equal to its length."""


@dataclass(frozen=True)
class GroupedTime:
    offset: int
    limit: int
    reduced_by: TimeReducedBy
    starts: tuple[int, ...] | None


@dataclass(frozen=True)
class GroupedSeries:
    groups: tuple[int, ...]
    """An index into the ``values`` of each key after the first."""
    values: tuple[float | None, ...]
    negative: tuple[float | None, ...] | None = None
    at: tuple[int, ...] | None = None


@dataclass(frozen=True)
class GroupedValues:
    """``keys`` describes each key of the query's ``group_by`` but ``TIME_KEY``, in its
    order. Each series runs along the first key, and the series are ordered by
    ``groups``, the earlier key varying slowest."""

    keys: tuple[GroupKeyValues, ...]
    series: tuple[GroupedSeries, ...]
    time: GroupedTime | None = None


@dataclass(frozen=True)
class GroupedValuesRead:
    version_id: str
    results_run_id: str | None
    """The run whose results were read; None for an input attribute."""
    unit: str | None
    varies_over_time: bool
    grouped: GroupedValues
