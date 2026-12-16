from __future__ import annotations

import json
from typing import Any

from tz_ps_models import SeriesAggregate, SeriesIndex, TypeColumns

from tz_ps_conductor.component_columns import ColumnsRequest, ComponentColumns
from tz_ps_conductor.series_csv import WideSeriesCsv
from tz_ps_conductor.series_read import NetworkSeriesRead


def build_columns_request(
    component_type: str, *attributes: str, **coordinates: str
) -> ColumnsRequest:
    return ColumnsRequest(
        (TypeColumns(component_type, frozenset(attributes)),),
        aggregates=(SeriesAggregate.MEAN,),
        coordinates=coordinates,
    )


def list_column_values(columns: ComponentColumns) -> dict[str, dict[str, object]]:
    (section,) = columns.sections
    return {
        attribute: dict(zip(section.names, values, strict=True))
        for attribute, values in section.columns.items()
    }


def list_column_members(columns: ComponentColumns) -> dict[str, tuple[str, ...]]:
    (section,) = columns.sections
    return section.members


def list_column_means(columns: ComponentColumns) -> dict[str, float | None]:
    return {
        f"{identity.component_name}.{identity.attribute}": found[SeriesAggregate.MEAN]
        for identity, found in sorted(columns.aggregates.items())
    }


def read_series_body(read: NetworkSeriesRead) -> dict[str, Any]:
    body: dict[str, Any] = json.loads(b"".join(read.iterate_json()))
    series: dict[str, Any] = body["series"]
    return series


def read_item_values(read: NetworkSeriesRead) -> list[Any]:
    body: dict[str, Any] = json.loads(b"".join(read.iterate_item_json()))
    values: list[Any] = body["values"]
    return values


def read_csv_rows(csv: WideSeriesCsv) -> list[str]:
    return b"".join(csv.iterate_csv()).decode("utf-8").split("\r\n")


def list_index_names(index: SeriesIndex) -> list[str]:
    return sorted(
        f"{held.identity.component_name}.{held.identity.attribute}" for held in index.series
    )
