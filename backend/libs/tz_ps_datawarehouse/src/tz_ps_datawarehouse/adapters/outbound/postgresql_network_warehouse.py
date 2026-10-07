"""``add`` stores a network's record and its first version, and drops its components: no
table holds them yet, so every other write and every read of a version's content raises
NotImplementedError."""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Any, NamedTuple

from sqlalchemy import Row, Select, delete, insert, select
from sqlalchemy.dialects.postgresql import insert as insert_or_ignore
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine
from tz_ps_models import (
    CopiedFrom,
    NetworkDiff,
    NetworkDocument,
    NetworkKey,
    NetworkModel,
    NetworkRecord,
    NetworkStatus,
    NetworkVersion,
    ProjectModel,
    SeriesIndex,
    SeriesSelection,
    VersionId,
    VersionInfo,
)
from tz_ps_ports import NetworkHandover, StoredObject

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._paths import get_project_name
from tz_ps_datawarehouse.adapters.outbound._postgresql_records import (
    BYTE_ORDER,
    build_version_info,
)
from tz_ps_datawarehouse.adapters.outbound._postgresql_schema import NETWORK, PROJECT, VERSION
from tz_ps_datawarehouse.adapters.outbound._postgresql_snapshots import (
    create_snapshot,
    write_first_snapshots,
)
from tz_ps_datawarehouse.errors import (
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    ProjectNotFoundError,
)
from tz_ps_datawarehouse.warehouse import (
    AsyncNetworkWarehouse,
    SeriesChange,
    SolveResult,
    TimestepsChange,
)

logger = logging.getLogger(__name__)

FIRST_VERSION = 1
NO_COMPONENTS = "the PostgreSQL warehouse stores no components yet"


class _Save(NamedTuple):
    title: str
    description: str
    created_at: datetime
    copied_from: CopiedFrom | None = None


class PostgresqlNetworkWarehouse(AsyncNetworkWarehouse):
    def __init__(self, engine: AsyncEngine) -> None:
        self._engine = engine

    @property
    def keeps_history(self) -> bool:
        return True

    async def add(
        self,
        network: NetworkModel,
        title: str,
        *,
        description: str = "",
        copied_from: CopiedFrom | None = None,
    ) -> VersionInfo:
        save = _Save(title, description, datetime.now(UTC), copied_from)
        async with self._engine.begin() as connection:
            project_id = await _lock_project(connection, network.project_name)
            if project_id is None:
                raise_logged(logger, ProjectNotFoundError(network.project_name))
            network_id = await _create_network(connection, project_id, network, save.created_at)
            row = await _create_first_version(connection, network_id, network, save)
            await write_first_snapshots(connection, network_id, FIRST_VERSION)
        logger.info("created network %r (project %r)", network.name, network.project_name)
        return build_version_info(row)

    async def update(
        self,
        key: NetworkKey,
        content: NetworkModel | SolveResult | SeriesChange | TimestepsChange | None,
        title: str,
        *,
        status: NetworkStatus | None = None,
        description: str = "",
        parent_version_id: VersionId = VersionId.LATEST,
        expected_version_id: VersionId | None = None,
        restored_from: VersionId | None = None,
    ) -> VersionInfo:
        raise NotImplementedError(NO_COMPONENTS)

    async def write_handover(
        self, key: NetworkKey, handover: NetworkHandover, version_id: VersionId
    ) -> None:
        raise NotImplementedError(NO_COMPONENTS)

    async def write_input_series(
        self,
        key: NetworkKey,
        target: StoredObject,
        *,
        version_id: VersionId | None = None,
        selection: SeriesSelection | None = None,
    ) -> NetworkRecord:
        raise NotImplementedError(NO_COMPONENTS)

    async def get_series_index(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SeriesIndex:
        raise NotImplementedError(NO_COMPONENTS)

    async def get_document(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkDocument:
        raise NotImplementedError(NO_COMPONENTS)

    async def get_version(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkVersion:
        if not await self.exists(key):
            raise_logged(logger, NetworkNotFoundError(key))
        raise NotImplementedError(NO_COMPONENTS)

    async def build_diff(
        self, network: NetworkModel, *, version_id: VersionId | None = None
    ) -> NetworkDiff:
        raise NotImplementedError(NO_COMPONENTS)

    async def get_record(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkRecord:
        raise NotImplementedError(NO_COMPONENTS)

    async def list_versions(
        self,
        key: NetworkKey,
        *,
        solved: bool | None = None,
        status: NetworkStatus | None = None,
        run_id: str | None = None,
        parent_version_id: VersionId | None = None,
    ) -> list[VersionInfo]:
        raise NotImplementedError(NO_COMPONENTS)

    async def delete(self, key: NetworkKey) -> None:
        async with self._engine.begin() as connection:
            network_id = await _lock_network(connection, key)
            await connection.execute(delete(NETWORK).where(NETWORK.c.network_id == network_id))
        logger.info("deleted network %r (project %r)", key.name, key.project)

    async def delete_version(self, key: NetworkKey, version_id: VersionId) -> None:
        raise NotImplementedError(NO_COMPONENTS)

    async def exists(self, key: NetworkKey) -> bool:
        async with self._engine.connect() as connection:
            found = await connection.execute(_select_network_id(key))
            return found.first() is not None

    async def list_records(self, project: str | ProjectModel | None = None) -> list[NetworkRecord]:
        raise NotImplementedError(NO_COMPONENTS)

    async def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]:
        statement = _select_keys()
        if project is not None:
            statement = statement.where(PROJECT.c.name == get_project_name(project))
        async with self._engine.connect() as connection:
            rows = (await connection.execute(statement)).all()
        return [NetworkKey(project=row.project, name=row.name) for row in rows]


def _select_keys() -> Select[Any]:
    return (
        select(PROJECT.c.name.label("project"), NETWORK.c.name)
        .join(PROJECT, PROJECT.c.project_id == NETWORK.c.project_id)
        .order_by(PROJECT.c.name.collate(BYTE_ORDER), NETWORK.c.name.collate(BYTE_ORDER))
    )


def _select_network_id(key: NetworkKey) -> Select[Any]:
    return (
        select(NETWORK.c.network_id)
        .join(PROJECT, PROJECT.c.project_id == NETWORK.c.project_id)
        .where(PROJECT.c.name == key.project, NETWORK.c.name == key.name)
    )


async def _lock_project(connection: AsyncConnection, project: str) -> int | None:
    """In key-share mode: a rename or delete of the project waits for this write, and this
    write waits for one already running and then finds the project gone."""
    statement = (
        select(PROJECT.c.project_id)
        .where(PROJECT.c.name == project)
        .with_for_update(key_share=True)
    )
    found: int | None = (await connection.execute(statement)).scalar()
    return found


async def _lock_network(connection: AsyncConnection, key: NetworkKey) -> int:
    project_id = await _lock_project(connection, key.project)
    network_id = None
    if project_id is not None:
        network_id = await _lock_network_row(connection, project_id, key.name)
    if network_id is None:
        raise_logged(logger, NetworkNotFoundError(key))
    return network_id


async def _lock_network_row(connection: AsyncConnection, project_id: int, name: str) -> int | None:
    statement = (
        select(NETWORK.c.network_id)
        .where(NETWORK.c.project_id == project_id, NETWORK.c.name == name)
        .with_for_update()
    )
    found: int | None = (await connection.execute(statement)).scalar()
    return found


async def _create_network(
    connection: AsyncConnection, project_id: int, network: NetworkModel, created_at: datetime
) -> int:
    statement = (
        insert_or_ignore(NETWORK)
        .values(project_id=project_id, name=network.name, created_at=created_at)
        .values(current_version_number=FIRST_VERSION)
        .on_conflict_do_nothing(index_elements=[NETWORK.c.project_id, NETWORK.c.name])
        .returning(NETWORK.c.network_id)
    )
    network_id: int | None = (await connection.execute(statement)).scalar()
    if network_id is None:
        raise_logged(logger, NetworkAlreadyExistsError(network.network_key))
    return network_id


async def _create_first_version(
    connection: AsyncConnection, network_id: int, network: NetworkModel, save: _Save
) -> Row[Any]:
    """The first version is its own keyframe."""
    keyframe_id = await create_snapshot(connection, network_id, FIRST_VERSION)
    statement = (
        insert(VERSION)
        .values(network_id=network_id, version_number=FIRST_VERSION, ancestors=[FIRST_VERSION])
        .values(keyframe_snapshot_id=keyframe_id, changes_since_keyframe=0)
        .values(title=save.title, description=save.description, status=network.status.value)
        .values(framework_name=network.framework_name, network_description=network.description)
        .values(metadata=network.metadata, timesteps=list(network.timesteps))
        .values(created_at=save.created_at, last_accessed_at=save.created_at)
        .values(_build_copied_from_columns(save.copied_from))
        .returning(*VERSION.c)
    )
    return (await connection.execute(statement)).one()


def _build_copied_from_columns(copied_from: CopiedFrom | None) -> dict[str, str | None]:
    if copied_from is None:
        return {}
    return {
        "copied_from_project": copied_from.project,
        "copied_from_network": copied_from.network,
        "copied_from_version_id": str(copied_from.version_id),
    }
