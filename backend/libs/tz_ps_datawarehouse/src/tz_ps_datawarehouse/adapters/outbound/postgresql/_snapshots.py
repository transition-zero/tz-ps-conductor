"""A keyframe lists the live rows of the version it is exact for, and nothing changes it
after it is written."""

from __future__ import annotations

from typing import Any

from sqlalchemy import Row, Select, insert, literal, select, update
from sqlalchemy.ext.asyncio import AsyncConnection

from tz_ps_datawarehouse.adapters.outbound.postgresql._lineage import (
    COMPONENTS,
    VALUES,
    Lineage,
    LineageTable,
    build_live_rows_query,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import SNAPSHOT, VERSION


async def create_snapshot(connection: AsyncConnection, network_id: int, version_number: int) -> int:
    statement = (
        insert(SNAPSHOT)
        .values(network_id=network_id, version_number=version_number)
        .returning(SNAPSHOT.c.snapshot_id)
    )
    snapshot_id: int = (await connection.execute(statement)).scalar_one()
    return snapshot_id


async def write_first_keyframe(
    connection: AsyncConnection, network_id: int, version_number: int, keyframe_id: int
) -> None:
    """The first version's live rows are the rows it added."""
    for table in (COMPONENTS, VALUES):
        added = select(literal(keyframe_id), table.rows.c.row_id, literal(network_id)).where(
            table.rows.c.network_id == network_id, table.rows.c.added_in == version_number
        )
        await _list_in_snapshot(connection, table, added)


async def write_keyframe(connection: AsyncConnection, version: Row[Any], lineage: Lineage) -> None:
    """``lineage`` is the lineage of ``version`` from the keyframe it held until now."""
    keyframe_id = await create_snapshot(connection, version.network_id, version.version_number)
    for table in (COMPONENTS, VALUES):
        live = build_live_rows_query(table, lineage).subquery("live")
        rows = select(literal(keyframe_id), live.c.row_id, lineage.network_id)
        await _list_in_snapshot(connection, table, rows)
    await connection.execute(
        update(VERSION)
        .where(
            VERSION.c.network_id == version.network_id,
            VERSION.c.version_number == version.version_number,
        )
        .values(keyframe_snapshot_id=keyframe_id, changes_since_keyframe=0)
    )


async def _list_in_snapshot(
    connection: AsyncConnection, table: LineageTable, rows: Select[Any]
) -> None:
    """``rows`` answers a snapshot id, a row id and a network id."""
    listed = table.snapshot_rows.c
    columns = [listed.snapshot_id, listed.row_id, listed.network_id]
    await connection.execute(table.snapshot_rows.insert().from_select(columns, rows))
