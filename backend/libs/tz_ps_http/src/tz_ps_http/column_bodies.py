"""The body of a columns read, shared by the REST route and the MCP map tool, so the two
answer the same JSON."""

from __future__ import annotations

from collections.abc import Mapping

from tz_ps_models import SeriesAggregate, SeriesIdentity

from tz_ps_conductor.component_columns import ColumnsRequest, ComponentColumns
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_http import schemas

_AggregatesBody = dict[str, dict[str, dict[str, dict[str, float | None]]]]


def build_columns_body(
    columns: ComponentColumns, request: ColumnsRequest, spellings: ComponentTypeSpellings
) -> schemas.ComponentColumns:
    return schemas.ComponentColumns(
        version_id=columns.version_id,
        types={
            section.url_token: schemas.ComponentTypeColumns(
                name=list(section.names),
                columns=dict(section.columns),
                total=section.total,
                members=(
                    {attribute: list(names) for attribute, names in section.members.items()}
                    if request.coordinates
                    else None
                ),
            )
            for section in columns.sections
        },
        limit=request.limit,
        offset=request.offset,
        aggregates=(
            _build_aggregates_body(columns.aggregates, spellings) if request.aggregates else None
        ),
    )


def _build_aggregates_body(
    aggregates: Mapping[SeriesIdentity, Mapping[SeriesAggregate, float | None]],
    spellings: ComponentTypeSpellings,
) -> _AggregatesBody:
    """A series whose component type the framework no longer declares is left out, as the
    series index leaves it out."""
    body: _AggregatesBody = {}
    for identity, found in aggregates.items():
        declared = spellings.find_declared_type(identity.component_type)
        if declared is None:
            continue
        for aggregate, value in found.items():
            by_type = body.setdefault(aggregate.value, {}).setdefault(declared.url_token, {})
            by_type.setdefault(identity.attribute, {})[identity.component_name] = value
    return body
