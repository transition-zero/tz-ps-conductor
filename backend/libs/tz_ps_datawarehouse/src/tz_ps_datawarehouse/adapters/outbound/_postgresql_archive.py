"""The archive of design section 10: when a version was last read, which output series no
version still needs, and how their numbers leave the ``value`` table and come back.

A row keeps ``archived_in`` after a restore, because the object it names still holds the
row's numbers, and a row's numbers never change."""

from __future__ import annotations

import asyncio
import json
import logging
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

from sqlalchemy import Row, text, update
from sqlalchemy.ext.asyncio import AsyncConnection
from tz_ps_models import NetworkStatus, ObjectKey
from tz_ps_ports import ObjectStore, StoredObject

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._postgresql_crossings import (
    PostgresqlAttachment,
    stage_archived_series,
)
from tz_ps_datawarehouse.adapters.outbound._postgresql_schema import VERSION
from tz_ps_datawarehouse.errors import CorruptRecordError

logger = logging.getLogger(__name__)

ARCHIVE_PREFIX = "archive"
READ_RENEWAL = timedelta(days=1)
"""How old a version's read time must be before a content read writes a new one."""

_PROTECTED_VERSIONS = """
WITH protected AS MATERIALIZED (
  SELECT version.ancestors
  FROM version
  JOIN network ON network.network_id = version.network_id
  WHERE version.network_id = :network_id
    AND (version.last_accessed_at >= :read_since
         OR version.version_number = network.current_version_number
         OR version.version_number = (
              SELECT max(solved.version_number) FROM version AS solved
              WHERE solved.network_id = :network_id AND solved.status = :succeeded))
)
"""

_NO_PROTECTED_VERSION_HOLDS_IT = """
NOT EXISTS (
  SELECT 1 FROM protected
  WHERE held.added_in = ANY(protected.ancestors)
    AND NOT EXISTS (
      SELECT 1 FROM value_removal AS removal
      WHERE removal.row_id = held.row_id AND removal.removed_in = ANY(protected.ancestors)))
"""

_READ_ARCHIVABLE_ROWS = text(f"""
{_PROTECTED_VERSIONS}
SELECT held.row_id, held.archived_in
FROM value AS held
WHERE held.network_id = :network_id
  AND held.is_output AND held.value_kind = 'series' AND held."values" IS NOT NULL
  AND {_NO_PROTECTED_VERSION_HOLDS_IT}
ORDER BY held.row_id
""")

_ARCHIVE_ROWS = text(f"""
{_PROTECTED_VERSIONS}
UPDATE value AS held
SET "values" = NULL, archived_in = coalesce(held.archived_in, :batch)
WHERE held.row_id = ANY(CAST(:row_ids AS bigint[]))
  AND held."values" IS NOT NULL
  AND {_NO_PROTECTED_VERSION_HOLDS_IT}
RETURNING held.row_id, held.archived_in
""")

_LOCK_NETWORK = text("SELECT network_id FROM network WHERE network_id = :network_id FOR UPDATE")

_LOCK_ROWS_IN_TURN = text("""
SELECT row_id FROM value WHERE row_id = ANY(CAST(:row_ids AS bigint[])) ORDER BY row_id FOR UPDATE
""")

_MOVE_RESTORED_ROWS = text("""
UPDATE value AS held
SET "values" = staged."values"
FROM staging_value AS staged
WHERE staged.staging_key = :staging_key
  AND held.row_id = ANY(CAST(:row_ids AS bigint[]))
  AND held."values" IS NULL
  AND held.component_type = staged.component_type
  AND held.component_name = staged.component_name
  AND held.attribute = staged.attribute
""")


@dataclass(frozen=True)
class ArchiveSpace:
    """The object store the archive writes to, one object for each batch."""

    object_store: ObjectStore

    def build_object(self, network_id: int, batch: str) -> StoredObject:
        return StoredObject(self.object_store, _build_key(network_id, batch))

    def validate_held(self, network_id: int, batch: str) -> None:
        """Raises CorruptRecordError when the object is gone: no other copy of its numbers
        exists."""
        key = _build_key(network_id, batch)
        if not self.object_store.exists(key):
            raise_logged(logger, CorruptRecordError(key))


def _build_key(network_id: int, batch: str) -> ObjectKey:
    return ObjectKey(f"{ARCHIVE_PREFIX}/{network_id}/{batch}.parquet")


@dataclass(frozen=True)
class ArchivePolicy:
    """Which rows stay: those a version holds that is current, is the network's most
    recent successful solve, or had a content read at ``read_since`` or later."""

    network_id: int
    read_since: datetime

    def serialize(self) -> dict[str, Any]:
        return {
            "network_id": self.network_id,
            "read_since": self.read_since,
            "succeeded": NetworkStatus.SUCCEEDED.value,
        }


async def update_last_accessed_at(connection: AsyncConnection, version: Row[Any]) -> None:
    """At most once a day for each version, so most reads write nothing."""
    now = datetime.now(UTC)
    if version.last_accessed_at > now - READ_RENEWAL:
        return
    await connection.execute(
        update(VERSION)
        .where(
            VERSION.c.network_id == version.network_id,
            VERSION.c.version_number == version.version_number,
            VERSION.c.last_accessed_at <= now - READ_RENEWAL,
        )
        .values(last_accessed_at=now)
    )


async def read_archivable_rows(
    connection: AsyncConnection, policy: ArchivePolicy
) -> list[Row[Any]]:
    return list(await connection.execute(_READ_ARCHIVABLE_ROWS, policy.serialize()))


async def archive_rows(
    connection: AsyncConnection, policy: ArchivePolicy, row_ids: Sequence[int], batch: str
) -> list[Row[Any]]:
    """Nulls the numbers of each row in ``row_ids`` that the policy still lets go, under the
    network lock, so no read of the network runs meanwhile. Answers the rows it changed.

    A row with no ``archived_in`` takes ``batch``, so ``batch``'s object must hold it."""
    locked = await connection.execute(_LOCK_NETWORK, {"network_id": policy.network_id})
    if locked.first() is None:
        return []
    parameters = {**policy.serialize(), "row_ids": list(row_ids), "batch": batch}
    return list(await connection.execute(_ARCHIVE_ROWS, parameters))


class SeriesRestore:
    """Brings archived numbers back inside the transaction of a content read. DuckDB
    stages them through a connection of its own, which that transaction cannot roll back,
    so the caller discards ``staging_key`` when ``is_staged``, whatever the outcome."""

    def __init__(self, attachment: PostgresqlAttachment, archive: ArchiveSpace) -> None:
        self._attachment = attachment
        self._archive = archive
        self.staging_key = json.dumps(["restore", uuid4().hex])
        self.is_staged = False

    async def restore(self, connection: AsyncConnection, archived: Sequence[Row[Any]]) -> None:
        """Locks the rows in row order, so two reads that restore one row cannot deadlock."""
        self.is_staged = True
        row_ids = [row.row_id for row in archived]
        for (network_id, batch), batch_row_ids in _group_by_batch(archived).items():
            self._archive.validate_held(network_id, batch)
            source = self._archive.build_object(network_id, batch)
            await asyncio.to_thread(
                stage_archived_series, self._attachment, source, self.staging_key, batch_row_ids
            )
        await connection.execute(_LOCK_ROWS_IN_TURN, {"row_ids": row_ids})
        moved = {"staging_key": self.staging_key, "row_ids": row_ids}
        await connection.execute(_MOVE_RESTORED_ROWS, moved)


def _group_by_batch(archived: Sequence[Row[Any]]) -> dict[tuple[int, str], list[int]]:
    grouped: dict[tuple[int, str], list[int]] = defaultdict(list)
    for row in archived:
        grouped[(row.network_id, row.archived_in)].append(row.row_id)
    return grouped
