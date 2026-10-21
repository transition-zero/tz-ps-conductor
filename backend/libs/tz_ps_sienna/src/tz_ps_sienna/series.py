"""A SingleTimeSeries of a modelled component, held on that component.

Its values are ``series[name=<series>]``. Each association field in ``SERIES_INFO_FIELDS``
is ``series_info[name=<series>,field=<field>]``. The time-axis fields are the network's
time axis.
"""

from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping
from datetime import UTC, datetime
from typing import Any, Final

from tz_ps_models.time_axis import parse_fixed_duration

from tz_ps_sienna.attribute_forms import encode_json
from tz_ps_sienna.component_types import (
    SERIES,
    SERIES_INFO,
    SERIES_INFO_FIELDS,
    SIENNA_ID,
    URL_TOKENS,
)

SINGLE_TIME_SERIES: Final = "SingleTimeSeries"
FORECAST_TYPES: Final = frozenset(
    {"Deterministic", "DeterministicSingleTimeSeries", "Probabilistic", "Scenarios"}
)
TIME_SERIES_ASSOCIATIONS: Final = "time_series_associations"
_FEATURES: Final = "features"


def build_series_name(series: str) -> str:
    return f"{SERIES}[name={series}]"


def build_series_info_name(series: str, field: str) -> str:
    return f"{SERIES_INFO}[name={series},field={field}]"


def list_modelled_ids(document: Mapping[str, Any]) -> frozenset[int]:
    return frozenset(
        record[SIENNA_ID]
        for component_type, records in document.get("components", {}).items()
        if component_type in URL_TOKENS
        for record in records
        if isinstance(record.get(SIENNA_ID), int)
    )


def is_modelled_series(row: Mapping[str, Any], modelled_ids: Collection[int]) -> bool:
    """A SingleTimeSeries of one float per step on a modelled component. Every other row,
    a forecast included, is carried."""
    return (
        row.get("time_series_type") == SINGLE_TIME_SERIES
        and row.get("owner_category") == "Component"
        and row.get("owner_id") in modelled_ids
        and row.get("element_type") == "f64"
        and row.get("element_shape") == []
    )


def list_modelled_series_rows(document: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    modelled_ids = list_modelled_ids(document)
    return [
        row
        for row in document.get(TIME_SERIES_ASSOCIATIONS, ())
        if is_modelled_series(row, modelled_ids)
    ]


def build_time_axis(row: Mapping[str, Any]) -> tuple[tuple[str, ...], str]:
    """The timesteps and resolution of a SingleTimeSeries' regular grid, each step a
    timestamp with no offset, as InfraStore stores every grid in UTC."""
    resolution = str(row["resolution"])
    step = parse_fixed_duration(resolution)
    if step is None:
        raise ValueError(
            f"series {row.get('name')!r} has the resolution {resolution!r}, which is not a "
            "fixed duration of days, hours, minutes and seconds"
        )
    start = datetime.fromisoformat(str(row["initial_timestamp"]))
    if start.tzinfo is not None:
        start = start.astimezone(UTC).replace(tzinfo=None)
    return tuple((start + step * index).isoformat() for index in range(row["length"])), resolution


def build_series_attributes(row: Mapping[str, Any], values: Iterable[float]) -> dict[str, Any]:
    series = str(row["name"])
    attributes: dict[str, Any] = {build_series_name(series): tuple(values)}
    for field in SERIES_INFO_FIELDS:
        held = row.get(field)
        if field == _FEATURES:
            held = encode_json(held) if held else None
        if held is not None:
            attributes[build_series_info_name(series, field)] = held
    return attributes
