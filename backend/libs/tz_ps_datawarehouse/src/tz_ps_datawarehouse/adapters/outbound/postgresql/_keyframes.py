"""A keyframe lists the rows in the version it is exact for, and nothing changes it
after it is written."""

from __future__ import annotations

from sqlalchemy import insert, literal, select
from sqlalchemy.ext.asyncio import AsyncConnection

from tz_ps_datawarehouse.adapters.outbound.postgresql._lineage import (
    COMPONENTS,
    VALUES,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import KEYFRAME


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
    for table in (COMPONENTS, VALUES):
        added = select(literal(keyframe_id), table.rows.c.row_id, literal(network_id)).where(
            table.rows.c.network_id == network_id, table.rows.c.added_in == version_number
        )
        listed = table.keyframe_rows.c
        columns = [listed.keyframe_id, listed.row_id, listed.network_id]
        await connection.execute(table.keyframe_rows.insert().from_select(columns, added))
