"""The search of design section 9. A condition finds its value rows through an index on
``attribute``, and only then the versions of their network that hold them."""

from __future__ import annotations

import operator
from collections.abc import Callable, Iterator
from typing import Any

from sqlalchemy import ColumnElement, Double, Select, and_, any_, exists, literal, select
from tz_ps_models import Comparison, ValueCondition, VersionQuery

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


def build_version_search_query(query: VersionQuery) -> Select[Any]:
    statement = (
        select(PROJECT.c.name.label("project"), NETWORK.c.name.label("network"), *VERSION.c)
        .select_from(VERSION)
        .join(NETWORK, NETWORK.c.network_id == VERSION.c.network_id)
        .join(PROJECT, PROJECT.c.project_id == NETWORK.c.project_id)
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


def _build_holders_query(condition: ValueCondition) -> Select[Any]:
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


def _iterate_value_filters(condition: ValueCondition) -> Iterator[ColumnElement[bool]]:
    yield VALUE.c.attribute == condition.attribute
    yield ~VALUE.c.is_unmapped
    if condition.component_type is not None:
        yield VALUE.c.component_type == condition.component_type
    yield _build_value_comparison(condition)


def _build_value_comparison(condition: ValueCondition) -> ColumnElement[bool]:
    compare = _COMPARE[condition.comparison]
    value = condition.value
    if isinstance(value, bool):
        return compare(VALUE.c.boolean_value, value)
    if isinstance(value, int | float):
        # PostgreSQL ranks NaN above every number and equal to itself.
        is_set = VALUE.c.number_value != literal(float("nan"), Double)
        return and_(compare(VALUE.c.number_value, float(value)), is_set)
    if condition.comparison is Comparison.EQUAL:
        return compare(VALUE.c.text_value, value)
    return compare(VALUE.c.text_value.collate(BYTE_ORDER), value)
