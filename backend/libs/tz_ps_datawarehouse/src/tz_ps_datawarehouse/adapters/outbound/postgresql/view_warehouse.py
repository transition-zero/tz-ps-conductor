"""The PostgreSQL ViewWarehouse: one ``network_views`` row for each network that
has saved any, holding the whole list as one document.

A save reads the row, applies the change, and writes with one statement that holds only
while the row's ``write_count`` is the one read. A save that lost the race changes no row and
starts again from what the winner stored, so no lock is held and none waits behind a save
of the network itself.

The row names the network by its id, so it follows a rename of the project, and it goes
when the network's row does.
"""

from __future__ import annotations

import logging
from collections.abc import Sequence
from typing import Any

from sqlalchemy import Select, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine
from tz_ps_models import NetworkKey, View

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._views import (
    build_views_to_store,
    parse_views,
    serialize_views,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._records import (
    FOREIGN_KEY_VIOLATION,
    is_violation,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import (
    NETWORK,
    NETWORK_VIEWS,
    PROJECT,
)
from tz_ps_datawarehouse.errors import CorruptRecordError, NetworkNotFoundError
from tz_ps_datawarehouse.view_warehouse import (
    AsyncViewWarehouse,
    ViewGuard,
    ViewsChange,
)

logger = logging.getLogger(__name__)

_NO_ROW = 0
"""The write count a first save is guarded on: a row another first save wrote holds 1."""


class PostgresqlViewWarehouse(AsyncViewWarehouse):
    def __init__(self, engine: AsyncEngine) -> None:
        self._engine = engine

    async def find(self, key: NetworkKey) -> Sequence[View] | None:
        async with self._engine.connect() as connection:
            held = (await connection.execute(_build_held_query(key))).one_or_none()
        return None if held is None else _parse(key, held.document)

    async def save(
        self,
        key: NetworkKey,
        change: ViewsChange,
        *,
        seed: Sequence[View],
        guard: ViewGuard | None = None,
    ) -> Sequence[View]:
        network_id = None
        while True:
            try:
                network_id, views = await self._save_unless_overtaken(
                    key, change, seed, guard, network_id
                )
            except IntegrityError as refused:
                # The network's row was removed after the read, and the save's row names it.
                if not is_violation(refused, FOREIGN_KEY_VIOLATION):
                    raise
                raise_logged(logger, NetworkNotFoundError(key), refused)
            if views is not None:
                logger.info(
                    "saved %d view(s) of network %r (project %r)",
                    len(views),
                    key.name,
                    key.project,
                )
                return views

    async def _save_unless_overtaken(
        self,
        key: NetworkKey,
        change: ViewsChange,
        seed: Sequence[View],
        guard: ViewGuard | None,
        network_id: int | None,
    ) -> tuple[int, tuple[View, ...] | None]:
        """The network's id, and None for the views, having written nothing, where
        another save moved the row on since the read. ``network_id`` is the id an earlier
        read of this save answered: a network that took the name since is another network,
        and the change was worked out for the first."""
        async with self._engine.begin() as connection:
            held = (await connection.execute(_build_held_query(key))).one_or_none()
            if held is None or network_id not in (None, held.network_id):
                raise_logged(logger, NetworkNotFoundError(key))
            views = build_views_to_store(key, _parse(key, held.document), change, seed, guard)
            read = _NO_ROW if held.write_count is None else held.write_count
            write = insert(NETWORK_VIEWS).values(
                network_id=held.network_id,
                write_count=read + 1,
                document=serialize_views(views),
            )
            written = await connection.execute(
                write.on_conflict_do_update(
                    index_elements=[NETWORK_VIEWS.c.network_id],
                    set_={
                        "write_count": write.excluded.write_count,
                        "document": write.excluded.document,
                    },
                    where=NETWORK_VIEWS.c.write_count == read,
                ).returning(NETWORK_VIEWS.c.write_count)
            )
            return held.network_id, None if written.scalar() is None else views


def _build_held_query(key: NetworkKey) -> Select[Any]:
    """One row for a network that exists, its views' columns null while it has saved
    none."""
    return (
        select(NETWORK.c.network_id, NETWORK_VIEWS.c.write_count, NETWORK_VIEWS.c.document)
        .join(PROJECT, PROJECT.c.project_id == NETWORK.c.project_id)
        .outerjoin(NETWORK_VIEWS, NETWORK_VIEWS.c.network_id == NETWORK.c.network_id)
        .where(PROJECT.c.name == key.project, NETWORK.c.name == key.name)
    )


def _parse(key: NetworkKey, document: Any) -> tuple[View, ...] | None:
    if document is None:
        return None
    try:
        return parse_views(document)
    except ValueError as unreadable:
        raise CorruptRecordError(
            f"the views of network {key.name!r} (project {key.project!r})"
        ) from unreadable
