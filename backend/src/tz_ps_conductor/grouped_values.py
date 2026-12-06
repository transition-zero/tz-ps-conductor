"""A formula's cells grouped by keys, combined across the components of each group inside
each time step, then reduced over time as the expression language's ``sum`` and ``mean``
reduce it. Only ``Cells.values`` is reduced: the start-up and shut-down costs ``Cells.once``
carries for a mean of ``opex`` are left out."""

from __future__ import annotations

import itertools
from collections.abc import Mapping, Sequence
from typing import NamedTuple

import numpy as np
import numpy.typing as npt
from tz_ps_expressions import MAX_EXPRESSION_CELLS
from tz_ps_models import (
    MAXIMUM_EXPRESSIONS,
    TIME_KEY,
    Aggregate,
    GroupedSeries,
    GroupKey,
    GroupLimit,
    OverTime,
    ReducedTime,
    TimeWindow,
    ValueQuery,
)
from tz_ps_models.expressions import Cells, FloatGrid, HeldGrid

from tz_ps_conductor.errors import InvalidValueQueryError, QueryTooLargeError

_MAX_KEYS = 3

_MAX_KEYS_OF_SEVERAL = 2

_NO_SUM_OVER_TIME = (
    "a sum over time takes a power or an energy, and this value counts the hours of each "
    "snapshot more than once, or divides by them; reduce it by its mean"
)


class Groups(NamedTuple):
    time: ReducedTime | None
    keys: tuple[GroupKey, ...]
    series: tuple[GroupedSeries, ...]


class PreCombined(NamedTuple):
    """What a storage statement already combined for each row of ``cells``, where a row is
    a group of components and not one component.

    ``counts`` is how many held cells each value adds up, so a mean of several rows
    divides by the cells they counted and not by the rows. ``negative`` is the part of
    each value its cells below zero make, which ``split_by_sign`` shows apart from the
    rest; None where the query does not split.
    """

    counts: FloatGrid
    negative: FloatGrid | None

    def build_window(self, start: int, stop: int) -> PreCombined:
        return PreCombined(
            self.counts[:, start:stop],
            None if self.negative is None else self.negative[:, start:stop],
        )

    def build_rows(self, kept: npt.NDArray[np.bool_] | npt.NDArray[np.int64]) -> PreCombined:
        """The rows ``kept`` names, as a mask or as an order."""
        return PreCombined(
            self.counts[kept], None if self.negative is None else self.negative[kept]
        )


def validate_value_query(query: ValueQuery) -> None:
    keys = query.group_by
    if query.expressions:
        _validate_several_formulas(query)
    if len(keys) > _MAX_KEYS or len(set(keys)) != len(keys):
        raise InvalidValueQueryError("group_by", f"group by up to {_MAX_KEYS} different keys")
    if TIME_KEY in keys[1:]:
        raise InvalidValueQueryError("group_by", f"{TIME_KEY!r} may be the first key only")
    for key in query.limits:
        if key == TIME_KEY or key not in keys:
            raise InvalidValueQueryError(
                "limits", f"{key!r} is not a key of group_by other than {TIME_KEY!r}"
            )
    if query.time.limit is not None and query.time.limit < 1:
        raise InvalidValueQueryError("time.limit", "a window holds at least one snapshot")
    if query.time.bucket_starts == ():
        raise InvalidValueQueryError("time.bucket_starts", "a window holds at least one bucket")
    if query.time.bucket_starts is not None and TIME_KEY not in keys:
        raise InvalidValueQueryError(
            "time.bucket_starts", f"buckets need {TIME_KEY!r} as the first key of group_by"
        )
    if query.split_by_sign and query.aggregate is not Aggregate.SUM:
        raise InvalidValueQueryError("split_by_sign", "split_by_sign needs aggregate sum")
    if query.aggregate is not Aggregate.COUNT:
        if not query.expression and not query.expressions:
            raise InvalidValueQueryError("expression", "only a count of a filter needs no formula")
        return
    if not query.expression and query.filter is None:
        raise InvalidValueQueryError("aggregate", "a count needs a formula or a filter")
    if TIME_KEY in keys:
        raise InvalidValueQueryError("group_by", f"a count has no {TIME_KEY!r} key")
    if query.time != TimeWindow():
        raise InvalidValueQueryError("time", "a count reads no time window")
    if query.over_time is not None:
        raise InvalidValueQueryError("over_time", "a count is not reduced over time")


def _validate_several_formulas(query: ValueQuery) -> None:
    if query.expression:
        raise InvalidValueQueryError("expressions", "send expression or expressions, not both")
    if not 2 <= len(query.expressions) <= MAXIMUM_EXPRESSIONS or not all(query.expressions):
        raise InvalidValueQueryError(
            "expressions", f"send two to {MAXIMUM_EXPRESSIONS} formulas, none of them empty"
        )
    keys = query.group_by
    if not 1 <= len(keys) <= _MAX_KEYS_OF_SEVERAL or TIME_KEY in keys:
        raise InvalidValueQueryError(
            "group_by", f"several formulas are grouped by one or two keys other than {TIME_KEY!r}"
        )
    if query.split_by_sign:
        raise InvalidValueQueryError("split_by_sign", "several formulas take no split_by_sign")
    if query.limits:
        raise InvalidValueQueryError("limits", "several formulas take no limits")
    if query.aggregate is Aggregate.COUNT:
        raise InvalidValueQueryError("aggregate", "several formulas take no count")


def validate_cell_count(count: int) -> None:
    if count > MAX_EXPRESSION_CELLS:
        raise QueryTooLargeError(
            f"the formula reads {count:,} values, more than the {MAX_EXPRESSION_CELLS:,} one "
            "query may read; narrow it with a selection"
        )


def build_grouped_values(
    cells: Cells,
    key_values: Mapping[str, Sequence[str | None]],
    query: ValueQuery,
    pre: PreCombined | None = None,
) -> Groups:
    """``key_values`` holds, for each key of ``query.group_by`` but ``TIME_KEY``, each row's
    value. ``pre`` is what a storage statement already combined for each row, and None
    where each row is one component. Raises InvalidValueQueryError for a window or a time
    key the cells refuse."""
    by_time = TIME_KEY in query.group_by
    if by_time and not cells.has_time:
        raise InvalidValueQueryError(
            "group_by", f"the formula does not vary over time, so it has no {TIME_KEY!r} key"
        )
    if not cells.has_time and query.time != TimeWindow():
        raise InvalidValueQueryError("time", "the formula does not vary over time")
    values, is_held = cells.values, cells.is_held
    time = None
    if cells.has_time:
        start, stop, starts = build_window(query.time, values.shape[1], by_time)
        values, is_held = values[:, start:stop], is_held[:, start:stop]
        pre = None if pre is None else pre.build_window(start, stop)
        reduced_by = query.over_time or (OverTime.SUM if cells.hours == 1 else OverTime.MEAN)
        time = ReducedTime(start, stop - start, reduced_by, starts if by_time else None)
    keys = [key for key in query.group_by if key != TIME_KEY]
    codes = np.zeros((values.shape[0], len(keys)), dtype=np.int64)
    group_keys = []
    for column, key in enumerate(keys):
        uniques = list(dict.fromkeys(key_values[key]))
        index = {label: position for position, label in enumerate(uniques)}
        rows = np.asarray([index[label] for label in key_values[key]], dtype=np.int64)
        weight = _calculate_weights(values, is_held, rows, cells, time, query, pre)
        codes[:, column], group_key = _build_codes(
            key, uniques, rows, weight, query.limits.get(key)
        )
        group_keys.append(group_key)
    kept = (codes >= 0).all(axis=1)
    combinations, inverse = np.unique(codes[kept], axis=0, return_inverse=True)
    combined, held, negative = _build_over_time(
        *_build_combined(
            values[kept],
            is_held[kept],
            inverse,
            query,
            None if pre is None else pre.build_rows(kept),
        ),
        cells,
        time,
    )
    series = _build_series(combinations, combined, held, negative, group_keys, by_time)
    return Groups(time, tuple(group_keys), series)


def build_shared_groups(
    answers: Sequence[Groups],
) -> tuple[tuple[GroupKey, ...], list[tuple[GroupedSeries, ...]]]:
    """The keys several formulas share, and each formula's series laid out over them.

    ``answers`` are grouped by the same one or two keys, none of them ``TIME_KEY`` and none
    limited. Each shared key holds every group any answer holds, in the order the answers
    first hold them. Every answer gets the same series in the same order, one for each
    group of the second key where there is one, with None where it holds no value."""
    key_count = len(answers[0].keys)
    labels = [
        list(dict.fromkeys(label for held in answers for label in held.keys[position].values))
        for position in range(key_count)
    ]
    rests = [(code,) for code in range(len(labels[1]))] if key_count > 1 else [()]
    shared = tuple(
        GroupKey(answers[0].keys[position].by, tuple(held), len(held), has_other=False)
        for position, held in enumerate(labels)
    )
    return shared, [_build_series_over(labels, rests, answer) for answer in answers]


def _build_series_over(
    labels: Sequence[Sequence[str | None]], rests: Sequence[tuple[int, ...]], answer: Groups
) -> tuple[GroupedSeries, ...]:
    """One formula's values by the labels of their groups, read back in the shared order.
    No series where no formula holds a group, as one formula alone answers."""
    if not labels[0]:
        return ()
    values = {
        (answer.keys[0].values[along], *(answer.keys[1].values[code] for code in series.groups)): (
            value
        )
        for series in answer.series
        for along, value in enumerate(series.values)
    }
    return tuple(
        GroupedSeries(
            rest,
            tuple(values.get((first, *(labels[1][code] for code in rest))) for first in labels[0]),
        )
        for rest in rests
    )


def build_window(window: TimeWindow, count: int, by_time: bool) -> tuple[int, int, tuple[int, ...]]:
    start = window.offset
    if start < 0 or (start >= count and window != TimeWindow()):
        raise InvalidValueQueryError("time.offset", f"the period has {count} snapshots")
    stop = count if window.limit is None else start + window.limit
    if stop > count:
        raise InvalidValueQueryError("time.limit", f"the window ends past the {count} snapshots")
    starts = window.bucket_starts
    if not by_time:
        return start, stop, (start,)
    if starts is None:
        return start, stop, tuple(range(start, stop))
    if (
        starts[0] != start
        or starts[-1] >= stop
        or any(b <= a for a, b in itertools.pairwise(starts))
    ):
        raise InvalidValueQueryError(
            "time.bucket_starts",
            "bucket starts must increase from the window's offset and stay inside it",
        )
    return start, stop, starts


def _calculate_weights(
    values: FloatGrid,
    is_held: HeldGrid,
    rows: npt.NDArray[np.int64],
    cells: Cells,
    time: ReducedTime | None,
    query: ValueQuery,
    pre: PreCombined | None,
) -> FloatGrid:
    """Each group's sum of absolute values, combined and reduced as the answer is."""
    reduced, held, negative = _build_over_time(
        *_build_combined(values, is_held, rows, query, pre), cells, time
    )
    weight = np.where(held, np.abs(reduced), 0.0).sum(axis=1)
    if negative is not None:
        weight += np.where(held, np.abs(negative), 0.0).sum(axis=1)
    return weight


def _build_codes(
    key: str,
    uniques: Sequence[str | None],
    rows: npt.NDArray[np.int64],
    weight: FloatGrid,
    limit: GroupLimit | None,
) -> tuple[npt.NDArray[np.int64], GroupKey]:
    """Each row's group, ranked largest first, -1 where the limit leaves the row out."""
    order = sorted(
        range(len(uniques)),
        key=lambda position: (
            -weight[position],
            uniques[position] is None,
            uniques[position] or "",
        ),
    )
    count = len(order) if limit is None else min(limit.count, len(order))
    has_other = limit is not None and limit.other and len(order) > count
    rank = np.full(len(uniques), -1, dtype=np.int64)
    rank[order[:count]] = np.arange(count)
    if has_other:
        rank[order[count:]] = count
    kept = tuple(uniques[position] for position in order[:count])
    return rank[rows], GroupKey(key, kept, len(uniques), has_other)


def _build_combined(
    values: FloatGrid,
    is_held: HeldGrid,
    inverse: npt.NDArray[np.int64],
    query: ValueQuery,
    pre: PreCombined | None,
) -> tuple[FloatGrid, HeldGrid, FloatGrid | None]:
    """Each group's value at each time step, whether any row holds it, and with
    ``split_by_sign`` the negative part apart from the positive."""
    if values.shape[0] == 0:
        empty = np.zeros((0, values.shape[1]))
        return empty, empty.astype(np.bool_), empty if query.split_by_sign else None
    order = np.argsort(inverse, kind="stable")
    starts = np.searchsorted(inverse[order], np.arange(inverse.max() + 1))
    values, is_held = values[order], is_held[order]
    counts, parts = _build_parts(values, is_held, order, query, pre)
    held = np.logical_or.reduceat(is_held, starts, axis=0)
    negative = None
    with np.errstate(all="ignore"):
        match query.aggregate:
            case Aggregate.SUM if query.split_by_sign:
                assert parts is not None, "a split answers its negative part"
                negative = np.add.reduceat(parts, starts)
                combined = np.add.reduceat(np.where(is_held, values, 0.0), starts) - negative
            case Aggregate.SUM:
                combined = np.add.reduceat(np.where(is_held, values, 0.0), starts)
            case Aggregate.MEAN:
                summed = np.add.reduceat(np.where(is_held, values, 0.0), starts)
                combined = summed / np.add.reduceat(counts, starts)
            case Aggregate.MAX:
                combined = np.maximum.reduceat(np.where(is_held, values, -np.inf), starts)
            case Aggregate.MIN:
                combined = np.minimum.reduceat(np.where(is_held, values, np.inf), starts)
    return combined, held, negative


def _build_parts(
    values: FloatGrid,
    is_held: HeldGrid,
    order: npt.NDArray[np.int64],
    query: ValueQuery,
    pre: PreCombined | None,
) -> tuple[FloatGrid, FloatGrid | None]:
    """How many cells each row counts, and the part of it below zero. A row that is one
    component counts one cell and carries its own value below zero; one that storage
    already combined carries both."""
    if pre is None:
        counts = is_held.astype(np.float64)
        negative = np.where(is_held & (values < 0), values, 0.0) if query.split_by_sign else None
        return counts, negative
    windowed = pre.build_rows(order)
    return windowed.counts, windowed.negative


def _build_over_time(
    combined: FloatGrid,
    held: HeldGrid,
    negative: FloatGrid | None,
    cells: Cells,
    time: ReducedTime | None,
) -> tuple[FloatGrid, HeldGrid, FloatGrid | None]:
    if time is None:
        return combined, held, negative
    window = slice(time.offset, time.offset + time.limit)
    starts = (time.offset,) if time.starts is None else time.starts
    buckets = np.asarray(starts, dtype=np.int64) - time.offset
    weights = cells.build_weights()[window]
    scale = cells.build_sum_scale()
    if scale is None:
        if time.reduced_by is OverTime.SUM:
            raise InvalidValueQueryError("over_time", _NO_SUM_OVER_TIME)
        scale = cells.build_weights()
    reduced, reduced_held = _build_reduced(combined, held, buckets, scale[window], weights, time)
    if negative is not None:
        negative, _ = _build_reduced(negative, held, buckets, scale[window], weights, time)
    return reduced, reduced_held, negative


def _build_reduced(
    values: FloatGrid,
    held: HeldGrid,
    buckets: npt.NDArray[np.int64],
    scale: FloatGrid,
    weights: FloatGrid,
    time: ReducedTime,
) -> tuple[FloatGrid, HeldGrid]:
    """As ``sum`` and ``mean`` over time reduce in the expression language."""
    if values.shape[0] == 0 or values.shape[1] == 0:
        shape = (values.shape[0], len(buckets))
        return np.zeros(shape), np.zeros(shape, dtype=np.bool_)
    with np.errstate(all="ignore"):
        summed = np.add.reduceat(np.where(held, values * scale, 0.0), buckets, axis=1)
        reduced_held = np.logical_or.reduceat(held, buckets, axis=1)
        if time.reduced_by is OverTime.SUM:
            return summed, reduced_held
        count = np.add.reduceat(np.where(held, weights, 0.0), buckets, axis=1)
        return summed / count, reduced_held & (count > 0)


def _build_series(
    combinations: npt.NDArray[np.int64],
    values: FloatGrid,
    held: HeldGrid,
    negative: FloatGrid | None,
    keys: Sequence[GroupKey],
    by_time: bool,
) -> tuple[GroupedSeries, ...]:
    if not keys and len(combinations) == 0:
        nulls = (None,) * values.shape[1]
        return (GroupedSeries((), nulls, None if negative is None else nulls),)
    if by_time or not keys:
        return tuple(
            GroupedSeries(
                tuple(int(code) for code in combination),
                _build_numbers(values[row], held[row]),
                None if negative is None else _build_numbers(negative[row], held[row]),
            )
            for row, combination in enumerate(combinations)
        )
    first = keys[0]
    width = len(first.values) + first.has_other
    rests = sorted({tuple(int(code) for code in combination[1:]) for combination in combinations})
    along = {rest: position for position, rest in enumerate(rests)}
    grid = np.zeros((len(rests), width))
    grid_held = np.zeros((len(rests), width), dtype=np.bool_)
    grid_negative = None if negative is None else np.zeros((len(rests), width))
    for row, combination in enumerate(combinations):
        target = along[tuple(int(code) for code in combination[1:])], int(combination[0])
        grid[target], grid_held[target] = values[row, 0], held[row, 0]
        if grid_negative is not None and negative is not None:
            grid_negative[target] = negative[row, 0]
    return tuple(
        GroupedSeries(
            rest,
            _build_numbers(grid[row], grid_held[row]),
            None if grid_negative is None else _build_numbers(grid_negative[row], grid_held[row]),
        )
        for row, rest in enumerate(rests)
    )


def _build_numbers(values: FloatGrid, held: HeldGrid) -> tuple[float | None, ...]:
    return tuple(
        float(value) if is_held else None
        for value, is_held in zip(values.tolist(), held.tolist(), strict=True)
    )
