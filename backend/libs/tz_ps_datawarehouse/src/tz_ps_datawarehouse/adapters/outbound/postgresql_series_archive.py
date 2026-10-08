"""The archive job of design section 10, one network at a time."""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from sqlalchemy import Row, select
from sqlalchemy.ext.asyncio import AsyncEngine
from tz_ps_ports import StoredObject

from tz_ps_datawarehouse.adapters.outbound._postgresql_archive import (
    ArchivePolicy,
    ArchiveSpace,
    archive_rows,
    read_archivable_rows,
)
from tz_ps_datawarehouse.adapters.outbound._postgresql_crossings import (
    PostgresqlAttachment,
    write_archive_object,
)
from tz_ps_datawarehouse.adapters.outbound._postgresql_schema import NETWORK
from tz_ps_datawarehouse.adapters.outbound._postgresql_settings import PostgresqlSettings
from tz_ps_datawarehouse.warehouse import AsyncSeriesArchive

logger = logging.getLogger(__name__)


class PostgresqlSeriesArchive(AsyncSeriesArchive):
    """The object is written before the transaction that nulls the numbers: a stop between
    the two leaves an object that no row names, and never a row without its numbers."""

    def __init__(self, engine: AsyncEngine, settings: PostgresqlSettings) -> None:
        self._engine = engine
        self._attachment = PostgresqlAttachment.build(engine.url, settings.limits)
        self._archive = ArchiveSpace(settings.object_store)
        self._archive_after = settings.archive_after

    async def archive_unread_series(self) -> int:
        read_since = datetime.now(UTC) - self._archive_after
        async with self._engine.connect() as connection:
            network_ids = (await connection.execute(select(NETWORK.c.network_id))).scalars()
            policies = [ArchivePolicy(network_id, read_since) for network_id in network_ids]
        moved = [await self._archive_network(policy) for policy in policies]
        return sum(moved)

    async def _archive_network(self, policy: ArchivePolicy) -> int:
        async with self._engine.connect() as connection:
            archivable = await read_archivable_rows(connection, policy)
        if not archivable:
            return 0
        moved = await self._move_out(policy, archivable, uuid4().hex)
        logger.info("archived %d series of network %d", len(moved), policy.network_id)
        return len(moved)

    async def _move_out(
        self, policy: ArchivePolicy, archivable: list[Row[Any]], batch: str
    ) -> list[Row[Any]]:
        target = self._archive.build_object(policy.network_id, batch)
        try:
            await self._write_archive_object(target, archivable)
        except Exception:
            target.discard()
            raise
        # A failed commit may still have committed, so only an answered one may discard.
        async with self._engine.begin() as connection:
            moved = await archive_rows(connection, policy, _list_row_ids(archivable), batch)
        if not any(row.archived_in == batch for row in moved):
            target.discard()
        return moved

    async def _write_archive_object(self, target: StoredObject, archivable: list[Row[Any]]) -> None:
        """A row that a restore brought back keeps the batch that holds its numbers."""
        unwritten = [row.row_id for row in archivable if row.archived_in is None]
        if unwritten:
            await asyncio.to_thread(write_archive_object, self._attachment, target, unwritten)


def _list_row_ids(rows: list[Row[Any]]) -> list[int]:
    return [row.row_id for row in rows]
