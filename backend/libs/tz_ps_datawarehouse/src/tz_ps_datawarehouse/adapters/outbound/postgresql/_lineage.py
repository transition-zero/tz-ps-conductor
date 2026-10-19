"""The live rows of one version (design section 5): a snapshot's rows, plus the rows the
versions of a segment added, less the rows they removed."""

from __future__ import annotations

from typing import Any, NamedTuple

from sqlalchemy import (
    BigInteger,
    ColumnElement,
    Integer,
    Row,
    Select,
    Table,
    and_,
    any_,
    case,
    exists,
    func,
    literal,
    select,
    union_all,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncConnection

from tz_ps_datawarehouse.adapters.outbound.postgresql._labels import (
    COMPONENT_COUNT,
    KEYFRAME_NUMBER,
    NETWORK_CREATED_AT,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import (
    COMPONENT,
    COMPONENT_REMOVAL,
    NETWORK,
    SNAPSHOT,
    SNAPSHOT_COMPONENT,
    SNAPSHOT_VALUE,
    VALUE,
    VALUE_REMOVAL,
    VERSION,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._values import SERIES


class Lineage(NamedTuple):
    """The bound values of one version, or the columns of a correlated ``version`` row."""

    network_id: ColumnElement[int]
    snapshot_id: ColumnElement[int]
    ancestors: ColumnElement[list[int]]
    keyframe_number: ColumnElement[int]


class LineageTable(NamedTuple):
    """A lineage table with its removals and its snapshot rows."""

    rows: Table
    removals: Table
    snapshot_rows: Table


COMPONENTS = LineageTable(COMPONENT, COMPONENT_REMOVAL, SNAPSHOT_COMPONENT)
VALUES = LineageTable(VALUE, VALUE_REMOVAL, SNAPSHOT_VALUE)

VERSION_ROW_LINEAGE = Lineage(
    VERSION.c.network_id,
    VERSION.c.keyframe_snapshot_id,
    VERSION.c.ancestors,
    select(SNAPSHOT.c.version_number)
    .where(SNAPSHOT.c.snapshot_id == VERSION.c.keyframe_snapshot_id)
    .correlate(VERSION)
    .scalar_subquery(),
)


class VersionAt(NamedTuple):
    row: Row[Any]
    lineage: Lineage


async def find_version(
    connection: AsyncConnection, network_id: int, version_number: int
) -> VersionAt | None:
    statement = (
        select(
            VERSION,
            NETWORK.c.current_version_number,
            NETWORK.c.created_at.label(NETWORK_CREATED_AT),
            VERSION_ROW_LINEAGE.keyframe_number.label(KEYFRAME_NUMBER),
        )
        .join(NETWORK, NETWORK.c.network_id == VERSION.c.network_id)
        .where(VERSION.c.network_id == network_id, VERSION.c.version_number == version_number)
    )
    row = (await connection.execute(statement)).first()
    return None if row is None else VersionAt(row, _bind_lineage(row))


def _bind_lineage(version: Row[Any]) -> Lineage:
    return Lineage(
        literal(version.network_id, BigInteger()),
        literal(version.keyframe_snapshot_id, BigInteger()),
        literal(version.ancestors, ARRAY(Integer)),
        literal(version._mapping[KEYFRAME_NUMBER], Integer()),
    )


def build_child_lineage(parent: Lineage, child: Row[Any]) -> Lineage:
    """``child`` holds its parent's keyframe."""
    return parent._replace(ancestors=literal(child.ancestors, ARRAY(Integer)))


def build_live_rows_query(table: LineageTable, lineage: Lineage) -> Select[Any]:
    """The two halves never share a row: a snapshot row was added on or before the
    keyframe's version, which the segment leaves out."""
    own_tables = (table.rows, table.removals, table.snapshot_rows)
    removed = (
        exists()
        .where(
            table.removals.c.row_id == table.rows.c.row_id,
            _is_in_segment(table.removals.c.removed_in, lineage),
        )
        .correlate_except(table.removals)
    )
    listed = (
        select(table.rows)
        .join(table.snapshot_rows, table.snapshot_rows.c.row_id == table.rows.c.row_id)
        .where(table.snapshot_rows.c.snapshot_id == lineage.snapshot_id, ~removed)
        .correlate_except(*own_tables)
    )
    added = (
        select(table.rows)
        .where(table.rows.c.network_id == lineage.network_id)
        .where(_is_in_segment(table.rows.c.added_in, lineage), ~removed)
        .correlate_except(*own_tables)
    )
    return select(union_all(listed, added).subquery("live"))


def _is_in_segment(number: ColumnElement[int], lineage: Lineage) -> ColumnElement[bool]:
    """The keyframe is on the version's ancestor list, and a version's number is always
    above its parent's, so the ancestors newer than the keyframe are those numbered above it."""
    return and_(number == any_(lineage.ancestors), number > lineage.keyframe_number)


VALUE_KEY_COLUMNS = (
    "row_id",
    "component_type",
    "component_name",
    "attribute",
    "is_unmapped",
    "is_output",
    "value_kind",
)


def build_live_value_keys_query(lineage: Lineage) -> Select[Any]:
    """Names each live value row and answers none of its numbers."""
    live = build_live_rows_query(VALUES, lineage).subquery("live")
    return select(*(live.c[name] for name in VALUE_KEY_COLUMNS))


def build_live_values_without_series_query(lineage: Lineage) -> Select[Any]:
    """Every live value row, a series with its ``length`` in place of its numbers and a
    curve's numbers as ``curve_values``."""
    live = build_live_rows_query(VALUES, lineage).subquery("live")
    is_series = live.c.value_kind == SERIES
    return select(
        *(column for column in live.c if column.name != "values"),
        case((is_series, None), else_=live.c["values"]).label("curve_values"),
        case((is_series, func.cardinality(live.c["values"]))).label("length"),
    )


def build_component_count_query(lineage: Lineage) -> Select[Any]:
    live = build_live_rows_query(COMPONENTS, lineage).subquery("live_components")
    return (
        select(live.c.component_type, func.count().label(COMPONENT_COUNT))
        .where(live.c.component_type != "")
        .group_by(live.c.component_type)
    )
