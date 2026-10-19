"""A network's row and one of its versions, read under the locks of design section 7."""

from __future__ import annotations

import logging
from typing import Any, NoReturn

from sqlalchemy import Row, Select, select
from sqlalchemy.ext.asyncio import AsyncConnection
from tz_ps_models import NetworkKey, VersionId

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound.postgresql._lineage import VersionAt, find_version
from tz_ps_datawarehouse.adapters.outbound.postgresql._records import (
    build_network_record_query,
    share_project_row,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._saves import HeldNetwork
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import NETWORK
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
    number = _resolve_version_number(key, network, version_id)
    found = await find_version(connection, network.network_id, number)
    if found is None:
        _raise_version_not_found(key, version_id)
    return found


async def get_record_row(
    connection: AsyncConnection,
    key: NetworkKey,
    network: HeldNetwork,
    version_id: VersionId | None,
) -> Row[Any]:
    number = _resolve_version_number(key, network, version_id)
    statement = build_network_record_query(network.network_id, number)
    row: Row[Any] | None = (await connection.execute(statement)).first()
    if row is None:
        _raise_version_not_found(key, version_id)
    return row


def _resolve_version_number(
    key: NetworkKey, network: HeldNetwork, version_id: VersionId | None
) -> int:
    if version_id is None or version_id == VersionId.LATEST:
        return network.current_version_number
    number = as_version_number(version_id)
    if number is None:
        _raise_version_not_found(key, version_id)
    return number


def _raise_version_not_found(key: NetworkKey, version_id: VersionId | None) -> NoReturn:
    raise_logged(logger, VersionNotFoundError(key, version_id or VersionId.LATEST))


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
    project_id = await share_project_row(connection, key.project)
    row = None
    if project_id is not None:
        where = (NETWORK.c.project_id == project_id, NETWORK.c.name == key.name)
        row = (await connection.execute(statement.where(*where))).first()
    if row is None:
        raise_logged(logger, NetworkNotFoundError(key))
    return HeldNetwork(row.network_id, row.current_version_number)
