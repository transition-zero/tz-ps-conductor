"""Networks as lineage rows. A series is not stored yet: ``add`` leaves it out. A later
version, the handover, the series reads and a single version's delete raise
NotImplementedError."""

from __future__ import annotations

import logging
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any, NoReturn

from sqlalchemy import Row, Select, delete, insert, select
from sqlalchemy.dialects.postgresql import insert as insert_or_ignore
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine
from tz_ps_models import (
    CopiedFrom,
    NetworkAlias,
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
from tz_ps_datawarehouse.adapters.outbound._diffing import build_network_diff
from tz_ps_datawarehouse.adapters.outbound._project_name import get_project_name
from tz_ps_datawarehouse.adapters.outbound.postgresql._labels import PROJECT_NAME
from tz_ps_datawarehouse.adapters.outbound.postgresql._lineage import (
    COMPONENTS,
    VALUES,
    VersionAt,
    build_live_rows_query,
    find_version,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._records import (
    BYTE_ORDER,
    build_network_record,
    build_network_record_query,
    build_network_records_query,
    build_version_info,
    share_project_row,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._saves import (
    Change,
    HeldNetwork,
    VersionFields,
    serialize_version_fields,
    write_change,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import NETWORK, PROJECT, VERSION
from tz_ps_datawarehouse.adapters.outbound.postgresql._snapshots import (
    create_snapshot,
    write_first_keyframe,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._values import (
    build_document,
    build_network_content,
)
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    NetworkRenameNotSupportedError,
    ProjectNotFoundError,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.warehouse import (
    AsyncNetworkWarehouse,
    ConstraintsChange,
    SeriesChange,
    SolveResult,
    TimestepsChange,
    list_selected_versions,
    validate_update_arguments,
    validate_version_text,
)

logger = logging.getLogger(__name__)

FIRST_VERSION = 1
LAST_VERSION = 2**31 - 1
"""The highest number the ``int`` version columns hold."""
NO_SERIES = "the PostgreSQL warehouse stores no series yet"
NO_SAVES = "the PostgreSQL warehouse saves no later version yet"
NO_VERSION_DELETE = "the PostgreSQL warehouse deletes no single version yet"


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
        authoring_import_id: str | None = None,
    ) -> VersionInfo:
        validate_version_text(title, description)
        document = network.serialize_with_series_lengths()
        fields = replace(
            _build_fields(document, title, description),
            copied_from=copied_from,
            authoring_import_id=authoring_import_id,
        )
        async with self._engine.begin() as connection:
            project_id = await share_project_row(connection, network.project_name)
            if project_id is None:
                raise_logged(logger, ProjectNotFoundError(network.project_name))
            network_id = await _create_network(connection, project_id, network, fields.created_at)
            row = await _create_first_version(connection, network_id, fields)
            content = build_network_content(document)
            change = Change(added_components=content.components, added_values=content.values)
            await write_change(connection, network_id, FIRST_VERSION, fields.framework_name, change)
            await write_first_keyframe(
                connection, network_id, FIRST_VERSION, row.keyframe_snapshot_id
            )
        logger.info("created network %r (project %r)", network.name, network.project_name)
        return build_version_info(row)

    async def update(
        self,
        key: NetworkKey,
        content: NetworkModel
        | SolveResult
        | SeriesChange
        | TimestepsChange
        | ConstraintsChange
        | None,
        title: str,
        *,
        status: NetworkStatus | None = None,
        description: str = "",
        parent_version_id: VersionId = VersionId.LATEST,
        expected_version_id: VersionId | None = None,
        restored_from: VersionId | None = None,
    ) -> VersionInfo:
        validate_update_arguments(content, status, parent_version_id, expected_version_id)
        raise NotImplementedError(NO_SAVES)

    async def write_handover(
        self, key: NetworkKey, handover: NetworkHandover, version_id: VersionId
    ) -> None:
        raise NotImplementedError(NO_SERIES)

    async def write_input_series(
        self,
        key: NetworkKey,
        target: StoredObject,
        *,
        version_id: VersionId | None = None,
        selection: SeriesSelection | None = None,
    ) -> NetworkRecord:
        raise NotImplementedError(NO_SERIES)

    async def get_series_index(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SeriesIndex:
        raise NotImplementedError(NO_SERIES)

    async def get_document(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkDocument:
        raise NotImplementedError(NO_SERIES)

    async def get_version(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkVersion:
        async with self._engine.begin() as connection:
            network = await _lock_network_for_read(connection, key)
            found = await _get_version_at(connection, key, network, version_id)
            components = (
                await connection.execute(build_live_rows_query(COMPONENTS, found.lineage))
            ).all()
            values = (await connection.execute(build_live_rows_query(VALUES, found.lineage))).all()
        try:
            model = NetworkModel.model_validate(build_document(key, found.row, components, values))
        except (KeyError, TypeError, ValueError) as unreadable:
            raise_logged(logger, CorruptRecordError(_build_record_identity(key, found)), unreadable)
        return NetworkVersion(network=model, version=build_version_info(found.row))

    async def build_diff(
        self, network: NetworkModel, *, version_id: VersionId | None = None
    ) -> NetworkDiff:
        stored = await self.get_version(network.network_key, version_id=version_id)
        return build_network_diff(stored.network, network, log=logger)

    async def get_record(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkRecord:
        async with self._engine.begin() as connection:
            network = await _lock_network_for_read(connection, key)
            row = await _get_record_row(connection, key, network, version_id)
        return build_network_record(key, row)

    async def list_versions(
        self,
        key: NetworkKey,
        *,
        solved: bool | None = None,
        status: NetworkStatus | None = None,
        run_id: str | None = None,
        parent_version_id: VersionId | None = None,
    ) -> list[VersionInfo]:
        statement = select(VERSION).order_by(VERSION.c.version_number)
        async with self._engine.begin() as connection:
            network = await _lock_network_for_read(connection, key)
            where = VERSION.c.network_id == network.network_id
            rows = (await connection.execute(statement.where(where))).all()
        return list_selected_versions(
            [build_version_info(row) for row in rows],
            solved=solved,
            status=status,
            run_id=run_id,
            parent_version_id=parent_version_id,
        )

    async def rename(
        self, key: NetworkKey, new_name: str, *, expected_version_id: VersionId | None = None
    ) -> NetworkRecord:
        if not await self.exists(key):
            raise_logged(logger, NetworkNotFoundError(key))
        raise_logged(logger, NetworkRenameNotSupportedError(key))

    async def delete(self, key: NetworkKey) -> None:
        async with self._engine.begin() as connection:
            network = await _lock_network(connection, key)
            await connection.execute(
                delete(NETWORK).where(NETWORK.c.network_id == network.network_id)
            )
        logger.info("deleted network %r (project %r)", key.name, key.project)

    async def delete_version(self, key: NetworkKey, version_id: VersionId) -> None:
        raise NotImplementedError(NO_VERSION_DELETE)

    async def exists(self, key: NetworkKey) -> bool:
        async with self._engine.connect() as connection:
            found = await connection.execute(_select_network_id(key))
            return found.first() is not None

    async def list_aliases(self) -> list[NetworkAlias]:
        return []

    async def list_records(self, project: str | ProjectModel | None = None) -> list[NetworkRecord]:
        statement = build_network_records_query()
        if project is not None:
            statement = statement.where(PROJECT.c.name == get_project_name(project))
        async with self._engine.connect() as connection:
            rows = (await connection.execute(statement)).all()
        return [
            build_network_record(NetworkKey(row._mapping[PROJECT_NAME], row.name), row)
            for row in rows
        ]

    async def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]:
        statement = _select_keys()
        if project is not None:
            statement = statement.where(PROJECT.c.name == get_project_name(project))
        async with self._engine.connect() as connection:
            rows = (await connection.execute(statement)).all()
        return [NetworkKey(project=row._mapping[PROJECT_NAME], name=row.name) for row in rows]


def _as_version_number(version_id: str) -> int | None:
    """None for an id this backend never mints, such as ``"01"`` or ``"v1"``."""
    try:
        number = int(version_id)
    except ValueError:
        return None
    if str(number) != version_id or not FIRST_VERSION <= number <= LAST_VERSION:
        return None
    return number


def _build_record_identity(key: NetworkKey, found: VersionAt) -> str:
    return f"{key.project}/{key.name} version {found.row.version_number}"


def _build_fields(document: dict[str, Any], title: str, description: str) -> VersionFields:
    return VersionFields(
        title=title,
        description=description,
        created_at=datetime.now(UTC),
        status=NetworkStatus(document["status"]),
        framework_name=document["framework_name"],
        network_description=document["description"],
        metadata=document["metadata"],
        timesteps=tuple(document["timesteps"]),
    )


async def _get_version_at(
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


async def _get_record_row(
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
    number = _as_version_number(version_id)
    if number is None:
        _raise_version_not_found(key, version_id)
    return number


def _raise_version_not_found(key: NetworkKey, version_id: VersionId | None) -> NoReturn:
    raise_logged(logger, VersionNotFoundError(key, version_id or VersionId.LATEST))


def _select_keys() -> Select[Any]:
    return (
        select(PROJECT.c.name.label(PROJECT_NAME), NETWORK.c.name)
        .join(PROJECT, PROJECT.c.project_id == NETWORK.c.project_id)
        .order_by(PROJECT.c.name.collate(BYTE_ORDER), NETWORK.c.name.collate(BYTE_ORDER))
    )


def _select_network_id(key: NetworkKey) -> Select[Any]:
    return (
        select(NETWORK.c.network_id)
        .join(PROJECT, PROJECT.c.project_id == NETWORK.c.project_id)
        .where(PROJECT.c.name == key.project, NETWORK.c.name == key.name)
    )


async def _lock_network(connection: AsyncConnection, key: NetworkKey) -> HeldNetwork:
    """For a write: two writes to one network take their version numbers in turn."""
    return await _get_locked_network(connection, key, _build_network_row_query().with_for_update())


async def _lock_network_for_read(connection: AsyncConnection, key: NetworkKey) -> HeldNetwork:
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
    connection: AsyncConnection, network_id: int, fields: VersionFields
) -> Row[Any]:
    """The first version is its own keyframe."""
    keyframe_id = await create_snapshot(connection, network_id, FIRST_VERSION)
    statement = (
        insert(VERSION)
        .values(network_id=network_id, version_number=FIRST_VERSION, ancestors=[FIRST_VERSION])
        .values(keyframe_snapshot_id=keyframe_id, changes_since_keyframe=0)
        .values(serialize_version_fields(fields))
        .returning(*VERSION.c)
    )
    return (await connection.execute(statement)).one()
