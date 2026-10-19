"""A keyframe lists the live rows of the version it is exact for, and nothing changes it
after it is written."""

from __future__ import annotations

from sqlalchemy import insert, literal, select
from sqlalchemy.ext.asyncio import AsyncConnection

from tz_ps_datawarehouse.adapters.outbound.postgresql._lineage import (
    COMPONENTS,
    VALUES,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import SNAPSHOT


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
        listed = table.snapshot_rows.c
        columns = [listed.snapshot_id, listed.row_id, listed.network_id]
        await connection.execute(table.snapshot_rows.insert().from_select(columns, added))
