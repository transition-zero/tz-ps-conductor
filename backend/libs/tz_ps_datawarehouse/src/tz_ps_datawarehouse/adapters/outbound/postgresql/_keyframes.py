"""A keyframe lists the rows in the version it is exact for, and nothing changes it
after it is written."""

from __future__ import annotations

from typing import Any

from sqlalchemy import Row, Select, insert, literal, select, text, update
from sqlalchemy.ext.asyncio import AsyncConnection

from tz_ps_datawarehouse.adapters.outbound.postgresql._lineage import (
    COMPONENTS,
    VALUES,
    Lineage,
    LineageTable,
    build_rows_in_version_query,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import KEYFRAME, VERSION

# A foreign key check that a connection planned while ``value`` was small can read every value
# row of the network for each keyframe row, so a large keyframe plans its checks again.
_DISCARD_CACHED_PLANS = text("DISCARD PLANS")


async def create_keyframe(connection: AsyncConnection, network_id: int, version_number: int) -> int:
    statement = (
        insert(KEYFRAME)
        .values(network_id=network_id, version_number=version_number)
        .returning(KEYFRAME.c.keyframe_id)
    )
    keyframe_id: int = (await connection.execute(statement)).scalar_one()
    return keyframe_id


async def write_first_keyframe(
    connection: AsyncConnection, network_id: int, version_number: int, keyframe_id: int
) -> None:
    """The rows in the first version are the rows it added."""
    await connection.execute(_DISCARD_CACHED_PLANS)
    for table in (COMPONENTS, VALUES):
        added = select(literal(keyframe_id), table.rows.c.row_id, literal(network_id)).where(
            table.rows.c.network_id == network_id, table.rows.c.added_in == version_number
        )
        await _list_in_keyframe(connection, table, added)


async def write_keyframe(connection: AsyncConnection, version: Row[Any], lineage: Lineage) -> None:
    """``lineage`` is the lineage of ``version`` from the keyframe it held until now."""
    keyframe_id = await create_keyframe(connection, version.network_id, version.version_number)
    await connection.execute(_DISCARD_CACHED_PLANS)
    for table in (COMPONENTS, VALUES):
        in_version = build_rows_in_version_query(table, lineage).subquery("in_version")
        rows = select(literal(keyframe_id), in_version.c.row_id, lineage.network_id)
        await _list_in_keyframe(connection, table, rows)
    await connection.execute(
        update(VERSION)
        .where(
            VERSION.c.network_id == version.network_id,
            VERSION.c.version_number == version.version_number,
        )
        .values(keyframe_id=keyframe_id, changes_since_keyframe=0)
    )


async def _list_in_keyframe(
    connection: AsyncConnection, table: LineageTable, rows: Select[Any]
) -> None:
    """``rows`` answers a keyframe id, a row id and a network id."""
    listed = table.keyframe_rows.c
    columns = [listed.keyframe_id, listed.row_id, listed.network_id]
    await connection.execute(table.keyframe_rows.insert().from_select(columns, rows))
