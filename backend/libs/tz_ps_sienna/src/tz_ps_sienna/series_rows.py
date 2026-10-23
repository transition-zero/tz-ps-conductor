"""The association rows of a network's series, as a document holds them.

A modelled series' row is rebuilt from its component, its ``series_info`` fields and the
network's time axis, and names its values by their content hash. A carried row is kept as
it was imported, except a forecast view that shares a modelled series' array, which is
pointed at that series' new array.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterator, Mapping, Sequence
from datetime import UTC
from typing import Any, Final, NamedTuple

from tz_ps_models import ComponentModel, NetworkModel
from tz_ps_models.time_axis import find_resolution, parse_timestamp

from tz_ps_sienna.component_types import SERIES_FAMILY, SERIES_INFO_FIELDS, URL_TOKENS
from tz_ps_sienna.content_hash import hash_float_array
from tz_ps_sienna.ids import find_id
from tz_ps_sienna.series import SINGLE_TIME_SERIES, build_series_info_name

DETERMINISTIC_VIEW: Final = "DeterministicSingleTimeSeries"
_SERIES_MEMBER: Final = re.compile(SERIES_FAMILY.pattern)
_FEATURES: Final = "features"
_ASSOCIATION_ID: Final = "association_id"
# The fields of a view that follow the series it views.
_VIEW_FIELDS: Final = ("uri", "data_hash", "array_shape", "initial_timestamp", "resolution")


class SeriesRows(NamedTuple):
    rows: list[dict[str, Any]]
    arrays: dict[str, tuple[float, ...]]
    """The values of each modelled series, by content hash."""
    modelled: list[dict[str, Any]]


class _Axis(NamedTuple):
    initial_timestamp: str
    resolution: str


def build_series_rows(model: NetworkModel, carried: Sequence[Mapping[str, Any]]) -> SeriesRows:
    """``carried`` are the carried rows, in their imported order, which the modelled rows
    follow."""
    modelled = list(_iterate_modelled_rows(model))
    arrays = {str(row["uri"]): values for row, values in modelled}
    rows = [dict(row) for row, _ in modelled]
    _set_association_ids(rows, carried)
    held_arrays = {(row["owner_id"], row["name"]): row for row in rows}
    kept = [_build_repointed_view(row, held_arrays) for row in carried]
    return SeriesRows([*kept, *rows], arrays, rows)


def holds_series_without_axis(model: NetworkModel) -> bool:
    """A series row needs a timestamp start and a resolution, which this axis cannot give."""
    return _find_axis(model) is None and any(
        _SERIES_MEMBER.fullmatch(parameter.attribute) is not None
        for component in model.components
        if component.component_type in URL_TOKENS
        for parameter in component.parameters
    )


def _iterate_modelled_rows(
    model: NetworkModel,
) -> Iterator[tuple[dict[str, Any], tuple[float, ...]]]:
    axis = _find_axis(model)
    for component in model.components:
        sienna_id = find_id(component)
        if component.component_type not in URL_TOKENS or sienna_id is None:
            continue
        for parameter in component.parameters:
            if axis is None or _SERIES_MEMBER.fullmatch(parameter.attribute) is None:
                continue
            series = parameter.attribute.removeprefix("series[name=").removesuffix("]")
            values = tuple(float(value) for value in parameter.values)
            yield _build_row(component, sienna_id, series, values, axis), values


def _build_row(
    component: ComponentModel,
    sienna_id: int,
    series: str,
    values: tuple[float, ...],
    axis: _Axis,
) -> dict[str, Any]:
    digest = hash_float_array(values)
    held = component.metadata
    info = {field: held.get(build_series_info_name(series, field)) for field in SERIES_INFO_FIELDS}
    features = info.pop(_FEATURES)
    row: dict[str, Any] = {
        _ASSOCIATION_ID: info.pop(_ASSOCIATION_ID),
        "owner_id": sienna_id,
        "owner_type": component.component_type,
        "owner_category": "Component",
        "time_series_type": SINGLE_TIME_SERIES,
        "name": series,
        _FEATURES: json.loads(features) if isinstance(features, str) else {},
        "uri": digest,
        "data_hash": digest,
        "element_type": "f64",
        "element_shape": [],
        "array_shape": [len(values)],
        **{field: value for field, value in info.items() if value is not None},
        "initial_timestamp": axis.initial_timestamp,
        "resolution": axis.resolution,
        "length": len(values),
    }
    return row


def _find_axis(model: NetworkModel) -> _Axis | None:
    """None when the axis has no timestamp start or no resolution, which the writer refuses
    before it builds a row."""
    if not model.timesteps:
        return None
    start = parse_timestamp(model.timesteps[0])
    resolution = model.resolution or find_resolution(model.timesteps)
    if start is None or resolution is None:
        return None
    if start.tzinfo is not None:
        start = start.astimezone(UTC)
    milliseconds = start.microsecond // 1000
    return _Axis(f"{start:%Y-%m-%dT%H:%M:%S}.{milliseconds:03d}Z", resolution)


def _set_association_ids(rows: list[dict[str, Any]], carried: Sequence[Mapping[str, Any]]) -> None:
    """A series created in Composer has no association id; it gets one above every id the
    document holds, in the order its rows are built, so every write gives the same."""
    held = [row.get(_ASSOCIATION_ID) for row in (*carried, *rows)]
    highest = max((value for value in held if isinstance(value, int)), default=0)
    for row in rows:
        if row[_ASSOCIATION_ID] is None:
            highest += 1
            row[_ASSOCIATION_ID] = highest


def _build_repointed_view(
    row: Mapping[str, Any], modelled: Mapping[tuple[object, object], Mapping[str, Any]]
) -> dict[str, Any]:
    viewed = modelled.get((row.get("owner_id"), row.get("name")))
    if row.get("time_series_type") != DETERMINISTIC_VIEW or viewed is None:
        return dict(row)
    return {**row, **{field: viewed[field] for field in _VIEW_FIELDS}}
