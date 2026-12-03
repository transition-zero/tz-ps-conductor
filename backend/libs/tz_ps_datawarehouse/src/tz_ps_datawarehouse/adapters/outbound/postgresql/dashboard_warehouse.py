"""The PostgreSQL DashboardWarehouse: one ``network_dashboards`` row for each network that
has saved any, holding the whole list as one document.

A save reads the row, applies the change, and writes with one statement that holds only
while the row's ``revision`` is the one read. A save that lost the race changes no row and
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
from tz_ps_models import Dashboard, NetworkKey

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._dashboards import (
    build_dashboards_to_store,
    parse_dashboards,
    serialize_dashboards,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._records import (
    FOREIGN_KEY_VIOLATION,
    is_violation,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import (
    NETWORK,
    NETWORK_DASHBOARDS,
    PROJECT,
)
from tz_ps_datawarehouse.dashboard_warehouse import (
    AsyncDashboardWarehouse,
    DashboardGuard,
    DashboardsChange,
)
from tz_ps_datawarehouse.errors import CorruptRecordError, NetworkNotFoundError

logger = logging.getLogger(__name__)

_NO_ROW = 0
"""The revision a first save is guarded on: a row another first save wrote holds 1."""


class PostgresqlDashboardWarehouse(AsyncDashboardWarehouse):
    def __init__(self, engine: AsyncEngine) -> None:
        self._engine = engine

    async def find(self, key: NetworkKey) -> Sequence[Dashboard] | None:
        async with self._engine.connect() as connection:
            held = (await connection.execute(_build_held_query(key))).one_or_none()
        return None if held is None else _parse(key, held.document)

    async def save(
        self,
        key: NetworkKey,
        change: DashboardsChange,
        *,
        seed: Sequence[Dashboard],
        guard: DashboardGuard | None = None,
    ) -> Sequence[Dashboard]:
        network_id = None
        while True:
            try:
                network_id, dashboards = await self._save_unless_overtaken(
                    key, change, seed, guard, network_id
                )
            except IntegrityError as refused:
                # The network's row was removed after the read, and the save's row names it.
                if not is_violation(refused, FOREIGN_KEY_VIOLATION):
                    raise
                raise_logged(logger, NetworkNotFoundError(key), refused)
            if dashboards is not None:
                logger.info(
                    "saved %d dashboard(s) of network %r (project %r)",
                    len(dashboards),
                    key.name,
                    key.project,
                )
                return dashboards

    async def _save_unless_overtaken(
        self,
        key: NetworkKey,
        change: DashboardsChange,
        seed: Sequence[Dashboard],
        guard: DashboardGuard | None,
        network_id: int | None,
    ) -> tuple[int, tuple[Dashboard, ...] | None]:
        """The network's id, and None for the dashboards, having written nothing, where
        another save moved the row on since the read. ``network_id`` is the id an earlier
        read of this save answered: a network that took the name since is another network,
        and the change was worked out for the first."""
        async with self._engine.begin() as connection:
            held = (await connection.execute(_build_held_query(key))).one_or_none()
            if held is None or network_id not in (None, held.network_id):
                raise_logged(logger, NetworkNotFoundError(key))
            dashboards = build_dashboards_to_store(
                key, _parse(key, held.document), change, seed, guard
            )
            read = _NO_ROW if held.revision is None else held.revision
            write = insert(NETWORK_DASHBOARDS).values(
                network_id=held.network_id,
                revision=read + 1,
                document=serialize_dashboards(dashboards),
            )
            written = await connection.execute(
                write.on_conflict_do_update(
                    index_elements=[NETWORK_DASHBOARDS.c.network_id],
                    set_={
                        "revision": write.excluded.revision,
                        "document": write.excluded.document,
                    },
                    where=NETWORK_DASHBOARDS.c.revision == read,
                ).returning(NETWORK_DASHBOARDS.c.revision)
            )
            return held.network_id, None if written.scalar() is None else dashboards


def _build_held_query(key: NetworkKey) -> Select[Any]:
    """One row for a network that exists, its dashboards' columns null while it has saved
    none."""
    return (
        select(NETWORK.c.network_id, NETWORK_DASHBOARDS.c.revision, NETWORK_DASHBOARDS.c.document)
        .join(PROJECT, PROJECT.c.project_id == NETWORK.c.project_id)
        .outerjoin(NETWORK_DASHBOARDS, NETWORK_DASHBOARDS.c.network_id == NETWORK.c.network_id)
        .where(PROJECT.c.name == key.project, NETWORK.c.name == key.name)
    )


def _parse(key: NetworkKey, document: Any) -> tuple[Dashboard, ...] | None:
    if document is None:
        return None
    try:
        return parse_dashboards(document)
    except ValueError as unreadable:
        raise CorruptRecordError(
            f"the dashboards of network {key.name!r} (project {key.project!r})"
        ) from unreadable
