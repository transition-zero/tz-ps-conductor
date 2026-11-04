"""A delete hides a network by emptying its ``project_id``, which no read matches, and a
scheduled job removes its rows later, one part for each transaction."""

from __future__ import annotations

from sqlalchemy import Table, Update, delete, select, update
from sqlalchemy.ext.asyncio import AsyncConnection

from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import COMPONENT, NETWORK, VALUE

PART_ROW_COUNT = 5_000
"""About 350 MB of hourly series, which a local disk removed in about 0.3 s, far below the
driver's limit on one statement."""


def build_hide_statement() -> Update:
    return update(NETWORK).values(project_id=None)


async def discard_part_of_a_deleted_network(connection: AsyncConnection) -> bool:
    """False when no deleted network is left. The network row goes last, so a stopped job
    leaves it hidden and the next run finds it again."""
    network_id = await _find_a_deleted_network_to_remove(connection)
    if network_id is None:
        return False
    for table in (VALUE, COMPONENT):
        if await _delete_part_of(connection, table, network_id):
            return True
    await connection.execute(delete(NETWORK).where(NETWORK.c.network_id == network_id))
    return True


async def _find_a_deleted_network_to_remove(connection: AsyncConnection) -> int | None:
    statement = (
        select(NETWORK.c.network_id)
        .where(NETWORK.c.project_id.is_(None))
        .order_by(NETWORK.c.network_id)
        .limit(1)
        .with_for_update()
    )
    return (await connection.execute(statement)).scalar()


async def _delete_part_of(connection: AsyncConnection, table: Table, network_id: int) -> bool:
    part = select(table.c.row_id).where(table.c.network_id == network_id).limit(PART_ROW_COUNT)
    result = await connection.execute(delete(table).where(table.c.row_id.in_(part)))
    return result.rowcount > 0
