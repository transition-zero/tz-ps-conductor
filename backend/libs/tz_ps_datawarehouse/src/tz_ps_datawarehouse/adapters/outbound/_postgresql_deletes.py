"""A single version's delete (design section 6.4). The foreign keys remove the rows the
version added and the removals it made; the code removes the keyframe it owns."""

from __future__ import annotations

from typing import Any

from sqlalchemy import Row, delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncConnection
from tz_ps_models import NetworkKey, VersionId

from tz_ps_datawarehouse.adapters.outbound._postgresql_saves import HeldNetwork
from tz_ps_datawarehouse.adapters.outbound._postgresql_schema import SNAPSHOT, VERSION
from tz_ps_datawarehouse.errors import (
    CurrentVersionCannotBeDeletedError,
    LastVersionError,
    VersionHasDerivedVersionsError,
)


async def build_delete_refusal(
    connection: AsyncConnection, key: NetworkKey, network: HeldNetwork, version: Row[Any]
) -> Exception | None:
    """None when nothing refuses the delete. ``network`` must be locked for a write, so no
    save adds a child meanwhile."""
    version_id = VersionId(str(version.version_number))
    total, derived = await _count_versions(connection, version)
    if total == 1:
        return LastVersionError(key, version_id)
    if version.version_number == network.current_version_number:
        return CurrentVersionCannotBeDeletedError(key, version_id)
    if derived:
        return VersionHasDerivedVersionsError(key, version_id, derived)
    return None


async def _count_versions(connection: AsyncConnection, version: Row[Any]) -> tuple[int, int]:
    """Every version of the network, and those that name ``version`` as either parent."""
    names_it = or_(
        VERSION.c.parent_version_number == version.version_number,
        VERSION.c.merge_parent_version_number == version.version_number,
    )
    statement = select(func.count(), func.count().filter(names_it)).where(
        VERSION.c.network_id == version.network_id
    )
    total, derived = (await connection.execute(statement)).one()
    return total, derived


async def delete_version(connection: AsyncConnection, version: Row[Any]) -> None:
    """The version row goes first, because it names its keyframe."""
    await connection.execute(
        delete(VERSION).where(
            VERSION.c.network_id == version.network_id,
            VERSION.c.version_number == version.version_number,
        )
    )
    await connection.execute(
        delete(SNAPSHOT).where(
            SNAPSHOT.c.snapshot_id == version.keyframe_snapshot_id,
            SNAPSHOT.c.version_number == version.version_number,
        )
    )
