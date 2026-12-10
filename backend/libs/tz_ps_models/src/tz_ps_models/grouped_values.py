from __future__ import annotations

from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from enum import StrEnum
from typing import TYPE_CHECKING, overload

import numpy as np
import numpy.typing as npt

from tz_ps_models.expressions import FilterOperator
from tz_ps_models.version import VersionId

if TYPE_CHECKING:
    from tz_ps_models import query_body
    from tz_ps_models.query_body import WindowedQueryBody
    from tz_ps_models.view import PanelQuery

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
    reads that holds its key, beside ``filter``."""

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


def build_value_query(panel: PanelQuery) -> ValueQuery:
    return build_body_value_query(panel)


def build_body_value_query(body: WindowedQueryBody) -> ValueQuery:
    window = body.time
    return ValueQuery(
        expression=body.expression,
        group_by=tuple(body.group_by),
        aggregate=body.aggregate,
        over_time=body.over_time,
        time=TimeWindow()
        if window is None
        else TimeWindow(
            window.offset,
            window.limit,
            None if window.bucket_starts is None else tuple(window.bucket_starts),
        ),
        limits={key: GroupLimit(held.count, held.other) for key, held in body.limits.items()},
        split_by_sign=body.split_by_sign,
        filter=None
        if body.filter is None
        else ValueFilter(
            body.filter.component_type,
            body.filter.match,
            build_filter_conditions(body.filter.conditions),
        ),
        expressions=tuple(body.expressions or ()),
    )


def build_filter_conditions(
    sent: Sequence[query_body.FilterCondition],
) -> tuple[FilterCondition, ...]:
    return tuple(
        FilterCondition(held.key, FilterOperator(held.operator), tuple(held.values))
        for held in sent
    )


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


class NumberRow(Sequence[float | None]):
    """A row of answered numbers that stays two arrays, so a long answer makes no Python
    object for each number until a caller reads one. A gap reads as None."""

    __slots__ = ("held", "numbers")

    def __init__(self, numbers: npt.NDArray[np.float64], held: npt.NDArray[np.bool_]) -> None:
        self.numbers = numbers
        self.held = held

    def __len__(self) -> int:
        return len(self.numbers)

    @overload
    def __getitem__(self, index: int) -> float | None: ...

    @overload
    def __getitem__(self, index: slice) -> tuple[float | None, ...]: ...

    def __getitem__(self, index: int | slice) -> float | None | tuple[float | None, ...]:
        if isinstance(index, slice):
            return tuple(self)[index]
        return float(self.numbers[index]) if self.held[index] else None

    def __iter__(self) -> Iterator[float | None]:
        return iter(self.list_numbers())

    def list_numbers(self) -> list[float | None]:
        return [
            number if is_held else None
            for number, is_held in zip(self.numbers.tolist(), self.held.tolist(), strict=True)
        ]

    def __eq__(self, other: object) -> bool:
        if isinstance(other, NumberRow | tuple | list):
            return tuple(self) == tuple(other)
        return NotImplemented

    def __hash__(self) -> int:
        return hash(tuple(self))

    def __repr__(self) -> str:
        return repr(tuple(self))


@dataclass(frozen=True)
class GroupedSeries:
    groups: tuple[int, ...]
    values: Sequence[float | None]
    negative: Sequence[float | None] | None = None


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
