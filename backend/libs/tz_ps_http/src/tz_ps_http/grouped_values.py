"""One value grouped as ``POST …/values:query`` answers it."""

from __future__ import annotations

from collections.abc import Sequence

from tz_ps_models import ExtendedFloat, GroupedValuesRead
from tz_ps_models import GroupLimit as ModelGroupLimit
from tz_ps_models import QueriedValue as ModelQueriedValue
from tz_ps_models import ValueQuery as ModelValueQuery
from tz_ps_models import ValueTimeQuery as ModelValueTimeQuery
from tz_ps_models.values import normalise_extended_float

from tz_ps_http.schemas import (
    GroupedSeries,
    GroupedTime,
    GroupedValues,
    GroupKeyValues,
    QueriedValueAnswer,
    ValueQuery,
)


def build_value_query(body: ValueQuery, component_type: str) -> ModelValueQuery:
    time = body.time
    return ModelValueQuery(
        component_type=component_type,
        value=ModelQueriedValue(body.value.kind, body.value.name),
        group_by=tuple(body.group_by),
        aggregate=body.aggregate,
        filters={key: frozenset(values) for key, values in body.filters.items()},
        time=ModelValueTimeQuery(
            time.offset,
            time.limit,
            time.reduce,
            None if time.bucket_starts is None else tuple(time.bucket_starts),
            time.max_points,
        ),
        limits={
            key: ModelGroupLimit(limit.count, limit.other) for key, limit in body.limits.items()
        },
        split_by_sign=body.split_by_sign,
    )


def build_grouped_values(body: ValueQuery, read: GroupedValuesRead) -> GroupedValues:
    grouped = read.grouped
    time = grouped.time
    return GroupedValues(
        version_id=read.version_id,
        results_run_id=read.results_run_id,
        value=QueriedValueAnswer(
            kind=body.value.kind,
            name=body.value.name,
            unit=read.unit,
            varies_over_time=read.varies_over_time,
        ),
        aggregate=body.aggregate,
        time=None
        if time is None
        else GroupedTime(
            offset=time.offset,
            limit=time.limit,
            reduced_by=time.reduced_by,
            starts=None if time.starts is None else list(time.starts),
        ),
        keys=[
            GroupKeyValues(
                by=key.by, values=list(key.values), total=key.total, has_other=key.has_other
            )
            for key in grouped.keys
        ],
        series=[
            GroupedSeries(
                groups=list(series.groups),
                values=_list_extended_floats(series.values),
                negative=None
                if series.negative is None
                else _list_extended_floats(series.negative),
                at=None if series.at is None else list(series.at),
            )
            for series in grouped.series
        ],
    )


def _list_extended_floats(values: Sequence[float | None]) -> list[ExtendedFloat | None]:
    return [None if value is None else normalise_extended_float(value) for value in values]
