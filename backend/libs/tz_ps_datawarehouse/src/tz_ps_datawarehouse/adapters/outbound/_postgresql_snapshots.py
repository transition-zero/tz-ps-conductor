"""The current snapshot, which every save that makes a version current brings in step in
the same transaction, and the keyframes. A keyframe is a copy of the current snapshot,
and nothing changes it after that copy."""

from __future__ import annotations

from sqlalchemy import insert, update
from sqlalchemy.ext.asyncio import AsyncConnection

from tz_ps_datawarehouse.adapters.outbound._postgresql_schema import NETWORK, SNAPSHOT


async def create_snapshot(connection: AsyncConnection, network_id: int, version_number: int) -> int:
    statement = (
        insert(SNAPSHOT)
        .values(network_id=network_id, version_number=version_number)
        .returning(SNAPSHOT.c.snapshot_id)
    )
    snapshot_id: int = (await connection.execute(statement)).scalar_one()
    return snapshot_id


async def write_first_snapshots(
    connection: AsyncConnection, network_id: int, version_number: int
) -> None:
    """The current snapshot lists no rows yet, because no table holds a component."""
    current_id = await create_snapshot(connection, network_id, version_number)
    await connection.execute(
        update(NETWORK)
        .where(NETWORK.c.network_id == network_id)
        .values(current_snapshot_id=current_id)
    )
