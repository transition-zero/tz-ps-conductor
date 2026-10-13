"""The keyframes. A keyframe lists the live rows of the version it is exact for, and
nothing changes it after it is written."""

from __future__ import annotations

from typing import Any

from sqlalchemy import Row, insert, update
from sqlalchemy.ext.asyncio import AsyncConnection

from tz_ps_datawarehouse.adapters.outbound.postgresql._lineage import (
    Lineage,
    write_live_rows,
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
    """The keyframe is still empty, so its lineage read is the rows the first version added."""
    lineage = Lineage(network_id, keyframe_id, [version_number])
    await write_live_rows(connection, keyframe_id, lineage)


async def write_keyframe(connection: AsyncConnection, version: Row[Any], lineage: Lineage) -> None:
    """``lineage`` is the lineage of ``version`` from the keyframe it held until now."""
    keyframe_id = await create_snapshot(connection, version.network_id, version.version_number)
    await write_live_rows(connection, keyframe_id, lineage)
    await connection.execute(
        update(VERSION)
        .where(
            VERSION.c.network_id == version.network_id,
            VERSION.c.version_number == version.version_number,
        )
        .values(keyframe_snapshot_id=keyframe_id, changes_since_keyframe=0)
    )
