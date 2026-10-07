"""A network's row and one of its versions, read under the locks of design section 7."""

from __future__ import annotations

import logging
from typing import Any

from sqlalchemy import Select, select
from sqlalchemy.ext.asyncio import AsyncConnection
from tz_ps_models import NetworkKey, VersionId

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._postgresql_lineage import VersionAt, find_version
from tz_ps_datawarehouse.adapters.outbound._postgresql_saves import HeldNetwork
from tz_ps_datawarehouse.adapters.outbound._postgresql_schema import NETWORK, PROJECT
from tz_ps_datawarehouse.errors import NetworkNotFoundError, VersionNotFoundError

logger = logging.getLogger(__name__)

FIRST_VERSION = 1
LAST_VERSION = 2**31 - 1
"""The highest number the ``int`` version columns hold."""


def as_version_number(version_id: str) -> int | None:
    """None for an id this backend never mints, such as ``"01"`` or ``"v1"``."""
    try:
        number = int(version_id)
    except ValueError:
        return None
    if str(number) != version_id or not FIRST_VERSION <= number <= LAST_VERSION:
        return None
    return number


async def get_version_at(
    connection: AsyncConnection,
    key: NetworkKey,
    network: HeldNetwork,
    version_id: VersionId | None,
) -> VersionAt:
    if version_id is None or version_id == VersionId.LATEST:
        number: int | None = network.current_version_number
    else:
        number = as_version_number(version_id)
    found = None if number is None else await find_version(connection, network.network_id, number)
    if found is None:
        raise_logged(logger, VersionNotFoundError(key, version_id or VersionId.LATEST))
    return found


async def lock_project(connection: AsyncConnection, project: str) -> int | None:
    """In key-share mode: a rename or delete of the project waits for this call's
    transaction, and this call waits for one already running and then finds the project
    gone."""
    statement = (
        select(PROJECT.c.project_id)
        .where(PROJECT.c.name == project)
        # read=True: key_share alone renders FOR NO KEY UPDATE, which serialises every network.
        .with_for_update(read=True, key_share=True)
    )
    found: int | None = (await connection.execute(statement)).scalar()
    return found


async def lock_network(connection: AsyncConnection, key: NetworkKey) -> HeldNetwork:
    """For a write: two writes to one network take their version numbers in turn."""
    return await _get_locked_network(connection, key, _build_network_row_query().with_for_update())


async def lock_network_for_read(connection: AsyncConnection, key: NetworkKey) -> HeldNetwork:
    """For a read: no write changes the network, and no rename moves its project, until
    the read's transaction ends."""
    held = _build_network_row_query().with_for_update(read=True)
    return await _get_locked_network(connection, key, held)


def _build_network_row_query() -> Select[Any]:
    return select(NETWORK.c.network_id, NETWORK.c.current_version_number)


async def _get_locked_network(
    connection: AsyncConnection, key: NetworkKey, statement: Select[Any]
) -> HeldNetwork:
    project_id = await lock_project(connection, key.project)
    row = None
    if project_id is not None:
        where = (NETWORK.c.project_id == project_id, NETWORK.c.name == key.name)
        row = (await connection.execute(statement.where(*where))).first()
    if row is None:
        raise_logged(logger, NetworkNotFoundError(key))
    return HeldNetwork(row.network_id, row.current_version_number)
