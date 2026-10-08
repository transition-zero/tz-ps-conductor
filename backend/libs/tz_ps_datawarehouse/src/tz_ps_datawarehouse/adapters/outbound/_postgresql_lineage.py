"""The live rows of one version (design section 5): a snapshot's rows, plus the rows the
versions of a segment added, less the rows they removed."""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any, NamedTuple

from sqlalchemy import (
    Integer,
    Label,
    Row,
    Select,
    Subquery,
    Table,
    and_,
    any_,
    bindparam,
    case,
    exists,
    func,
    literal,
    select,
    union_all,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncConnection

from tz_ps_datawarehouse.adapters.outbound._postgresql_schema import (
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
from tz_ps_datawarehouse.adapters.outbound._postgresql_values import SERIES


class Lineage(NamedTuple):
    """Which rows hold the live rows of one version: those of ``snapshot_id``, with the
    changes of each version in ``segment``."""

    network_id: int
    snapshot_id: int
    segment: list[int]


class LineageTable(NamedTuple):
    """A lineage table with its removals and its snapshot rows."""

    rows: Table
    removals: Table
    snapshot_rows: Table


COMPONENTS = LineageTable(COMPONENT, COMPONENT_REMOVAL, SNAPSHOT_COMPONENT)
VALUES = LineageTable(VALUE, VALUE_REMOVAL, SNAPSHOT_VALUE)


class VersionAt(NamedTuple):
    row: Row[Any]
    lineage: Lineage


async def find_version(
    connection: AsyncConnection, network_id: int, version_number: int
) -> VersionAt | None:
    """Every version, the current one included, reads its keyframe, with every ancestor
    the keyframe's version lacks."""
    keyframe = SNAPSHOT.alias("keyframe")
    keyframe_version = VERSION.alias("keyframe_version")
    statement = (
        select(
            VERSION,
            NETWORK.c.current_version_number,
            NETWORK.c.created_at.label("network_created_at"),
            keyframe_version.c.ancestors.label("keyframe_ancestors"),
        )
        .join(NETWORK, NETWORK.c.network_id == VERSION.c.network_id)
        .join(keyframe, keyframe.c.snapshot_id == VERSION.c.keyframe_snapshot_id)
        .join(
            keyframe_version,
            and_(
                keyframe_version.c.network_id == VERSION.c.network_id,
                keyframe_version.c.version_number == keyframe.c.version_number,
            ),
        )
        .where(VERSION.c.network_id == network_id, VERSION.c.version_number == version_number)
    )
    row = (await connection.execute(statement)).first()
    return (
        None if row is None else VersionAt(row, build_keyframe_lineage(row, row.keyframe_ancestors))
    )


def build_keyframe_lineage(version: Row[Any], keyframe_ancestors: Iterable[int]) -> Lineage:
    held = set(keyframe_ancestors)
    segment = [number for number in version.ancestors if number not in held]
    return Lineage(version.network_id, version.keyframe_snapshot_id, segment)


def build_live_rows_query(table: LineageTable, lineage: Lineage) -> Select[Any]:
    """The two halves never share a row: a snapshot row was added on the keyframe's own
    ancestors, which the segment leaves out."""
    segment = bindparam("segment", lineage.segment, type_=ARRAY(Integer))
    removed = exists().where(
        table.removals.c.row_id == table.rows.c.row_id, table.removals.c.removed_in == any_(segment)
    )
    listed = (
        select(table.rows)
        .join(table.snapshot_rows, table.snapshot_rows.c.row_id == table.rows.c.row_id)
        .where(table.snapshot_rows.c.snapshot_id == lineage.snapshot_id, ~removed)
    )
    added = select(table.rows).where(
        table.rows.c.network_id == lineage.network_id,
        table.rows.c.added_in == any_(segment),
        ~removed,
    )
    live = union_all(listed, added).subquery("live")
    return select(live)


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


def build_live_values_query(lineage: Lineage) -> Select[Any]:
    live = build_live_rows_query(VALUES, lineage).subquery("live")
    return select(live, _build_is_archived(live))


def build_live_values_without_series_query(lineage: Lineage) -> Select[Any]:
    """Every live value row, a series with its ``length`` in place of its numbers and a
    curve's numbers as ``curve_values``."""
    live = build_live_rows_query(VALUES, lineage).subquery("live")
    is_series = live.c.value_kind == SERIES
    return select(
        *(column for column in live.c if column.name != "values"),
        case((is_series, None), else_=live.c["values"]).label("curve_values"),
        case((is_series, func.cardinality(live.c["values"]))).label("length"),
        _build_is_archived(live),
    )


def _build_is_archived(live: Subquery) -> Label[bool]:
    """Whether only an archive object holds the row's numbers."""
    return and_(live.c["values"].is_(None), live.c.archived_in.is_not(None)).label("is_archived")


def build_component_count_query(lineage: Lineage) -> Select[Any]:
    live = build_live_rows_query(COMPONENTS, lineage).subquery("live_components")
    return (
        select(live.c.component_type, func.count().label("count"))
        .where(live.c.component_type != "")
        .group_by(live.c.component_type)
    )


async def write_live_rows(connection: AsyncConnection, snapshot_id: int, lineage: Lineage) -> None:
    for table in (COMPONENTS, VALUES):
        live = build_live_rows_query(table, lineage).subquery("live")
        await connection.execute(
            table.snapshot_rows.insert().from_select(
                ["snapshot_id", "row_id"], select(literal(snapshot_id), live.c.row_id)
            )
        )
