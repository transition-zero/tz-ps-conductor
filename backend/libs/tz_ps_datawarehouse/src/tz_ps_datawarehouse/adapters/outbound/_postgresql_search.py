"""The searches of design section 9.2. A condition finds its value rows through an index
on ``attribute``, and only then the versions of their network that hold them."""

from __future__ import annotations

import operator
from collections.abc import Callable, Iterator
from typing import Any

from sqlalchemy import (
    ColumnElement,
    FromClause,
    Integer,
    Select,
    Text,
    and_,
    any_,
    bindparam,
    exists,
    func,
    literal,
    select,
)
from sqlalchemy.dialects.postgresql import ARRAY
from tz_ps_models import (
    Comparison,
    SeriesCondition,
    SeriesMeasure,
    TimeSpan,
    ValueCondition,
    VersionQuery,
)

from tz_ps_datawarehouse.adapters.outbound._postgresql_buses import hash_bus_set
from tz_ps_datawarehouse.adapters.outbound._postgresql_records import BYTE_ORDER
from tz_ps_datawarehouse.adapters.outbound._postgresql_schema import (
    NETWORK,
    PROJECT,
    VALUE,
    VALUE_REMOVAL,
    VERSION,
)

_COMPARE: dict[Comparison, Callable[[Any, Any], ColumnElement[bool]]] = {
    Comparison.EQUAL: operator.eq,
    Comparison.LESS: operator.lt,
    Comparison.LESS_OR_EQUAL: operator.le,
    Comparison.GREATER: operator.gt,
    Comparison.GREATER_OR_EQUAL: operator.ge,
}

_MEASURE_COLUMN = {
    SeriesMeasure.TOTAL: VALUE.c.total,
    SeriesMeasure.MINIMUM: VALUE.c.minimum,
    SeriesMeasure.MAXIMUM: VALUE.c.maximum,
}

_EDGE_ENDS = ("bus0", "bus1")


def build_version_search_query(query: VersionQuery) -> Select[Any]:
    statement = (
        select(PROJECT.c.name.label("project"), NETWORK.c.name.label("network"), *VERSION.c)
        .select_from(VERSION)
        .join(NETWORK, NETWORK.c.network_id == VERSION.c.network_id)
        .join(PROJECT, PROJECT.c.project_id == NETWORK.c.project_id)
        .where(*_iterate_version_filters(query))
        .order_by(
            PROJECT.c.name.collate(BYTE_ORDER),
            NETWORK.c.name.collate(BYTE_ORDER),
            VERSION.c.version_number,
        )
    )
    for index, condition in enumerate(query.conditions):
        holders = _build_holders_query(condition).subquery(f"holders_{index}")
        statement = statement.join(
            holders,
            and_(
                holders.c.network_id == VERSION.c.network_id,
                holders.c.version_number == VERSION.c.version_number,
            ),
        )
    return statement


def _iterate_version_filters(query: VersionQuery) -> Iterator[ColumnElement[bool]]:
    if query.project is not None:
        yield PROJECT.c.name == query.project
    if query.framework_name is not None:
        yield VERSION.c.framework_name == query.framework_name
    if query.bus_names is not None:
        yield VERSION.c.bus_set_hash == hash_bus_set(query.bus_names)
    if query.time_span is not None:
        yield _build_holds_a_timestep_within(query.time_span)


def _build_holds_a_timestep_within(span: TimeSpan) -> ColumnElement[bool]:
    timesteps = func.unnest(VERSION.c.timesteps).table_valued("timestep").render_derived()
    within = timesteps.c.timestep.collate(BYTE_ORDER).between(span.start, span.end)
    return exists(select(literal(1)).select_from(timesteps).where(within))


def _build_holders_query(condition: ValueCondition | SeriesCondition) -> Select[Any]:
    """Every version of the row's network whose ancestors hold the version that added
    the row, and none of the versions that removed it."""
    holder = VERSION.alias("holder")
    removed = exists().where(
        VALUE_REMOVAL.c.row_id == VALUE.c.row_id,
        VALUE_REMOVAL.c.removed_in == any_(holder.c.ancestors),
    )
    held = and_(
        holder.c.network_id == VALUE.c.network_id, VALUE.c.added_in == any_(holder.c.ancestors)
    )
    return (
        select(holder.c.network_id, holder.c.version_number)
        .select_from(VALUE)
        .join(holder, held)
        .where(*_iterate_value_filters(condition), ~removed)
        .distinct()
    )


def _iterate_value_filters(
    condition: ValueCondition | SeriesCondition,
) -> Iterator[ColumnElement[bool]]:
    yield VALUE.c.attribute == condition.attribute
    yield ~VALUE.c.is_unmapped
    if condition.component_type is not None:
        yield VALUE.c.component_type == condition.component_type
    if isinstance(condition, SeriesCondition):
        column = _MEASURE_COLUMN[condition.measure]
        yield _COMPARE[condition.comparison](column, condition.number)
    else:
        yield _build_value_comparison(condition)


def _build_value_comparison(condition: ValueCondition) -> ColumnElement[bool]:
    compare = _COMPARE[condition.comparison]
    value = condition.value
    if isinstance(value, bool):
        return compare(VALUE.c.boolean_value, value)
    if isinstance(value, int | float):
        return compare(VALUE.c.number_value, float(value))
    if condition.comparison is Comparison.EQUAL:
        return compare(VALUE.c.text_value, value)
    return compare(VALUE.c.text_value.collate(BYTE_ORDER), value)


def build_edges_query(
    network_id: int, ancestors: list[int], bus_names: frozenset[str]
) -> Select[Any]:
    """A component is an edge when it holds a live ``bus0`` and a live ``bus1``, both
    among ``bus_names``."""
    held = bindparam("ancestors", ancestors, type_=ARRAY(Integer))
    buses = bindparam("bus_names", sorted(bus_names), type_=ARRAY(Text))
    first, second = (VALUE.alias(end) for end in _EDGE_ENDS)
    same_component = and_(
        second.c.network_id == first.c.network_id,
        second.c.component_type == first.c.component_type,
        second.c.component_name == first.c.component_name,
    )
    ends = zip((first, second), _EDGE_ENDS, strict=True)
    return (
        select(
            first.c.component_type,
            first.c.component_name.label("name"),
            first.c.text_value.label("bus0"),
            second.c.text_value.label("bus1"),
        )
        .join(second, same_component)
        .where(first.c.network_id == network_id)
        .where(*(_build_is_live_end(end, attribute, held, buses) for end, attribute in ends))
        .order_by(
            first.c.component_type.collate(BYTE_ORDER), first.c.component_name.collate(BYTE_ORDER)
        )
    )


def _build_is_live_end(
    end: FromClause, attribute: str, held: Any, buses: Any
) -> ColumnElement[bool]:
    removed = exists().where(
        VALUE_REMOVAL.c.row_id == end.c.row_id, VALUE_REMOVAL.c.removed_in == any_(held)
    )
    return and_(
        end.c.attribute == attribute,
        ~end.c.is_unmapped,
        end.c.text_value == any_(buses),
        end.c.added_in == any_(held),
        ~removed,
    )
