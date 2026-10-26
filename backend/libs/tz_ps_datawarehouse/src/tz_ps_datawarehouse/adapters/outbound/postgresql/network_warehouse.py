"""Networks as lineage rows. A series is not stored yet: a save leaves it out, and the
handover, the series reads and a single version's delete raise NotImplementedError."""

from __future__ import annotations

import logging
from dataclasses import dataclass, replace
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
from tz_ps_models.constraints import normalise_constraints
from tz_ps_ports import NetworkHandover, StoredObject

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._diffing import build_network_diff
from tz_ps_datawarehouse.adapters.outbound._project_name import get_project_name
from tz_ps_datawarehouse.adapters.outbound.postgresql._keyframes import (
    create_keyframe,
    write_first_keyframe,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._labels import PROJECT_NAME
from tz_ps_datawarehouse.adapters.outbound.postgresql._lineage import (
    COMPONENTS,
    VALUES,
    VersionAt,
    build_rows_in_version_query,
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
    build_change,
    create_version,
    read_version_components_and_values,
    serialize_version_fields,
    update_current_version,
    write_change,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import NETWORK, PROJECT, VERSION
from tz_ps_datawarehouse.adapters.outbound.postgresql._values import (
    build_document,
    build_incoming_components_and_values,
)
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    NetworkRenameNotSupportedError,
    ProjectNotFoundError,
    VersionConflictError,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.warehouse import (
    AsyncNetworkWarehouse,
    ConstraintsChange,
    SeriesChange,
    SolveResult,
    TimestepsChange,
    build_network_as_written,
    list_selected_versions,
    validate_update_arguments,
    validate_version_text,
)

logger = logging.getLogger(__name__)

FIRST_VERSION = 1
LAST_VERSION = 2**31 - 1
"""The highest number the ``int`` version columns hold."""
NO_SERIES = "the PostgreSQL warehouse stores no series yet"
NO_VERSION_DELETE = "the PostgreSQL warehouse deletes no single version yet"


@dataclass(frozen=True)
class _Update:
    key: NetworkKey
    content: NetworkModel | SolveResult | SeriesChange | TimestepsChange | ConstraintsChange | None
    title: str
    status: NetworkStatus | None
    description: str
    expected_version_id: VersionId | None
    restored_from: VersionId | None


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
        document = network.model_dump(mode="json")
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
            content = build_incoming_components_and_values(document)
            change = Change(added_components=content.components, added_values=content.values)
            await write_change(connection, network_id, FIRST_VERSION, fields.framework_name, change)
            await write_first_keyframe(connection, network_id, FIRST_VERSION, row.keyframe_id)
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
        validate_version_text(title, description)
        update = _Update(
            key, content, title, status, description, expected_version_id, restored_from
        )
        async with self._engine.begin() as connection:
            network = await _lock_network(connection, key)
            parent = await _get_version_at(connection, key, network, parent_version_id)
            written = await _write_version(connection, network, parent, update)
        logger.info(
            "saved version %d of network %r (project %r)",
            written.version_number,
            key.name,
            key.project,
        )
        return build_version_info(written)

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
                await connection.execute(build_rows_in_version_query(COMPONENTS, found.lineage))
            ).all()
            values = (
                await connection.execute(build_rows_in_version_query(VALUES, found.lineage))
            ).all()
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
        constraints=tuple(document["constraints"]),
    )


async def _write_version(
    connection: AsyncConnection, network: HeldNetwork, parent: VersionAt, update: _Update
) -> Row[Any]:
    if isinstance(update.content, SolveResult):
        return await _write_run_version(connection, network, parent, update, update.content)
    if isinstance(update.content, NetworkModel):
        change, fields = await _build_model_change(connection, parent, update, update.content)
    elif update.content is None:
        change, fields = await _build_change_without_outputs(connection, parent, update)
    elif isinstance(update.content, ConstraintsChange):
        change, fields = await _build_constraints_change(connection, parent, update, update.content)
    else:
        raise NotImplementedError(NO_SERIES)
    fields = replace(fields, restored_from=update.restored_from)
    written = await create_version(connection, parent, fields, change)
    expected = _build_expected_number(update.expected_version_id, network)
    if not await update_current_version(connection, network, written, expected):
        current = VersionId(str(network.current_version_number))
        expected_id = update.expected_version_id or current
        raise_logged(logger, VersionConflictError(update.key, expected_id, current))
    return written


def _build_expected_number(expected_version_id: VersionId | None, network: HeldNetwork) -> int:
    """A guard naming no version this backend mints expects a number no version holds."""
    if expected_version_id is None:
        return network.current_version_number
    return _as_version_number(expected_version_id) or 0


async def _build_model_change(
    connection: AsyncConnection, parent: VersionAt, update: _Update, network: NetworkModel
) -> tuple[Change, VersionFields]:
    written = build_network_as_written(update.key, network, update.status)
    document = written.model_dump(mode="json")
    in_parent = await read_version_components_and_values(connection, parent.lineage)
    change = build_change(in_parent, build_incoming_components_and_values(document))
    return change, _build_fields(document, update.title, update.description)


async def _build_change_without_outputs(
    connection: AsyncConnection, parent: VersionAt, update: _Update
) -> tuple[Change, VersionFields]:
    """The parent less its outputs, as ``document_without_results`` makes it: no metadata,
    and the status the caller names."""
    in_parent = await read_version_components_and_values(connection, parent.lineage)
    fields = VersionFields(
        title=update.title,
        description=update.description,
        created_at=datetime.now(UTC),
        status=update.status or NetworkStatus.NOT_RUN,
        framework_name=parent.row.framework_name,
        network_description=parent.row.network_description,
        metadata={},
        timesteps=tuple(parent.row.timesteps),
        constraints=tuple(parent.row.constraints),
    )
    return Change(removed_values=in_parent.outputs), fields


async def _build_constraints_change(
    connection: AsyncConnection, parent: VersionAt, update: _Update, content: ConstraintsChange
) -> tuple[Change, VersionFields]:
    constraints = normalise_constraints(content.constraints)
    change, fields = await _build_change_without_outputs(connection, parent, update)
    return change, replace(fields, constraints=tuple(c.model_dump() for c in constraints))


async def _write_run_version(
    connection: AsyncConnection,
    network: HeldNetwork,
    parent: VersionAt,
    update: _Update,
    result: SolveResult,
) -> Row[Any]:
    """A run's save never conflicts: it takes the current version only while its parent
    still holds it, and otherwise stays in the history."""
    if result.handover is not None:
        raise NotImplementedError(NO_SERIES)
    attempt = result.authored_by
    replayed = await _find_attempt_version(connection, network.network_id, attempt.attempt_id)
    if replayed is not None:
        return replayed
    change, fields = await _build_change_without_outputs(connection, parent, update)
    authored = replace(
        fields,
        authoring_run_id=attempt.run_id,
        authoring_attempt_id=attempt.attempt_id,
        restored_from=update.restored_from,
    )
    written = await create_version(connection, parent, authored, change)
    await update_current_version(connection, network, written, parent.row.version_number)
    return written


async def _find_attempt_version(
    connection: AsyncConnection, network_id: int, attempt_id: str
) -> Row[Any] | None:
    statement = select(VERSION).where(
        VERSION.c.network_id == network_id, VERSION.c.authoring_attempt_id == attempt_id
    )
    return (await connection.execute(statement)).first()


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
    keyframe_id = await create_keyframe(connection, network_id, FIRST_VERSION)
    statement = (
        insert(VERSION)
        .values(network_id=network_id, version_number=FIRST_VERSION, ancestors=[FIRST_VERSION])
        .values(keyframe_id=keyframe_id, changes_since_keyframe=0)
        .values(serialize_version_fields(fields))
        .returning(*VERSION.c)
    )
    return (await connection.execute(statement)).one()
