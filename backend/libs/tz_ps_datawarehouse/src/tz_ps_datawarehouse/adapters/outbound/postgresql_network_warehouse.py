"""Networks as lineage rows."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import datetime
from typing import Any, NamedTuple

from sqlalchemy import Row, Select, delete, insert, select, text
from sqlalchemy.dialects.postgresql import insert as insert_or_ignore
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine
from tz_ps_models import (
    HeldSeries,
    NetworkDiff,
    NetworkKey,
    NetworkModel,
    NetworkRecord,
    NetworkStatus,
    NetworkVersion,
    ProjectModel,
    SeriesIdentity,
    SeriesIndex,
    SeriesSelection,
    VersionId,
    VersionInfo,
)
from tz_ps_ports import NetworkHandover, StoredObject

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._diffing import build_network_diff
from tz_ps_datawarehouse.adapters.outbound._handover_codec import HANDOVER_INLINE_LIMIT
from tz_ps_datawarehouse.adapters.outbound._paths import get_project_name
from tz_ps_datawarehouse.adapters.outbound._postgresql_archive import (
    ArchiveSpace,
    SeriesRestore,
    update_last_accessed_at,
)
from tz_ps_datawarehouse.adapters.outbound._postgresql_changes import (
    Staged,
    UpdateRequest,
    build_attempt_staging_key,
    build_change_without_outputs,
    build_fields,
    build_model_change,
    build_series_change,
    build_sliced_change,
    build_solved_change,
    stage_content,
)
from tz_ps_datawarehouse.adapters.outbound._postgresql_crossings import (
    PostgresqlAttachment,
    copy_series,
    write_handover_objects,
)
from tz_ps_datawarehouse.adapters.outbound._postgresql_deletes import (
    build_delete_refusal,
    delete_version,
)
from tz_ps_datawarehouse.adapters.outbound._postgresql_lineage import (
    COMPONENTS,
    Lineage,
    VersionAt,
    build_component_count_query,
    build_live_rows_query,
    build_live_values_query,
    build_live_values_without_series_query,
    find_version,
)
from tz_ps_datawarehouse.adapters.outbound._postgresql_networks import (
    FIRST_VERSION,
    as_version_number,
    get_version_at,
    lock_network,
    lock_network_for_read,
    lock_project,
)
from tz_ps_datawarehouse.adapters.outbound._postgresql_records import (
    BYTE_ORDER,
    build_network_record,
    build_network_records_query,
    build_version_info,
)
from tz_ps_datawarehouse.adapters.outbound._postgresql_saves import (
    Change,
    HeldNetwork,
    VersionFields,
    create_version,
    serialize_version_fields,
    update_current_version,
    write_change,
)
from tz_ps_datawarehouse.adapters.outbound._postgresql_schema import NETWORK, PROJECT, VERSION
from tz_ps_datawarehouse.adapters.outbound._postgresql_series import discard_staged_rows
from tz_ps_datawarehouse.adapters.outbound._postgresql_settings import PostgresqlSettings
from tz_ps_datawarehouse.adapters.outbound._postgresql_snapshots import (
    create_snapshot,
    write_first_keyframe,
    write_keyframe,
)
from tz_ps_datawarehouse.adapters.outbound._postgresql_values import (
    SERIES,
    build_document,
    build_network_content,
    build_topology,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import build_version_to_write
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
    NetworkAlreadyExistsError,
    ProjectNotFoundError,
    VersionConflictError,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.warehouse import (
    AsyncNetworkWarehouse,
    SeriesChange,
    SolveResult,
    TimestepsChange,
    list_selected_versions,
    validate_update_arguments,
)

logger = logging.getLogger(__name__)


class _Written(NamedTuple):
    row: Row[Any]
    is_new: bool
    """False for a replayed publish, which answers the version the first publish wrote."""


class _VersionRows(NamedTuple):
    """One version's live rows, with no series number among them."""

    found: VersionAt
    components: list[Row[Any]]
    values: list[Row[Any]]
    component_counts: dict[str, int]

    def list_input_series(self) -> list[Row[Any]]:
        return [row for row in self.values if row.value_kind == SERIES and not row.is_output]


_LOCK_THE_ATTEMPT = text("SELECT pg_advisory_lock(hashtextextended(:key, 0))")
_UNLOCK_THE_ATTEMPT = text("SELECT pg_advisory_unlock(hashtextextended(:key, 0))")


class PostgresqlNetworkWarehouse(AsyncNetworkWarehouse):
    """A handover crosses through a DuckDB session of its own, in a worker thread, so the
    event loop serves other calls meanwhile.

    A content read, ``get_version`` or ``write_handover``, records when the version was
    read and brings back the numbers the archive moved, in the transaction that reads it.
    The archive job takes the network row for update, so it cannot run in between."""

    def __init__(self, engine: AsyncEngine, settings: PostgresqlSettings) -> None:
        self._engine = engine
        self._attachment = PostgresqlAttachment.build(engine.url, settings.limits)
        self._keyframe_interval = settings.keyframe_interval
        self._archive = ArchiveSpace(settings.object_store)

    async def add(self, network: NetworkModel, title: str, *, description: str = "") -> VersionInfo:
        document = network.model_dump(mode="json")
        fields = build_fields(document, title, description)
        async with self._engine.begin() as connection:
            project_id = await lock_project(connection, network.project_name)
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
        content: NetworkModel | SolveResult | SeriesChange | TimestepsChange | None,
        title: str,
        *,
        status: NetworkStatus | None = None,
        description: str = "",
        parent_version_id: VersionId = VersionId.LATEST,
        expected_version_id: VersionId | None = None,
    ) -> VersionInfo:
        validate_update_arguments(content, status, parent_version_id, expected_version_id)
        request = UpdateRequest(key, content, title, status, description, expected_version_id)
        async with self._hold_the_attempt(request):
            if isinstance(content, SolveResult):
                replayed = await self._find_replayed_version(key, content.authored_by.attempt_id)
                if replayed is not None:
                    return build_version_info(replayed)
            written = await self._stage_and_write(request, parent_version_id)
        logger.info(
            "saved version %d of network %r (project %r)",
            written.version_number,
            key.name,
            key.project,
        )
        return build_version_info(written)

    @asynccontextmanager
    async def _hold_the_attempt(self, request: UpdateRequest) -> AsyncIterator[None]:
        """Calls that publish one attempt run one at a time, because they stage, move and
        discard rows under one staging key."""
        content = request.content
        if not isinstance(content, SolveResult):
            yield
            return
        attempt = {"key": build_attempt_staging_key(request.key, content.authored_by.attempt_id)}
        async with self._engine.connect() as opened:
            # A session lock needs no transaction, and an open one would sit idle for the call.
            connection = await opened.execution_options(isolation_level="AUTOCOMMIT")
            await connection.execute(_LOCK_THE_ATTEMPT, attempt)
            try:
                yield
            finally:
                await connection.execute(_UNLOCK_THE_ATTEMPT, attempt)

    async def _stage_and_write(
        self, request: UpdateRequest, parent_version_id: VersionId
    ) -> Row[Any]:
        staged = await asyncio.to_thread(
            stage_content, self._attachment, request.key, request.content
        )
        try:
            return await self._write_version(request, parent_version_id, staged)
        finally:
            await self._discard_staged(staged)

    async def _find_replayed_version(self, key: NetworkKey, attempt_id: str) -> Row[Any] | None:
        """Before the handover is read, which a replay need not find again."""
        async with self._engine.begin() as connection:
            network = await lock_network_for_read(connection, key)
            return await _find_attempt_version(connection, network.network_id, attempt_id)

    async def _write_version(
        self, request: UpdateRequest, parent_version_id: VersionId, staged: Staged | None
    ) -> Row[Any]:
        async with self._engine.begin() as connection:
            network = await lock_network(connection, request.key)
            parent = await get_version_at(connection, request.key, network, parent_version_id)
            written = await _write_version(connection, network, parent, request, staged)
            if self._is_keyframe_due(written):
                lineage = _build_written_lineage(parent, written.row)
                await write_keyframe(connection, written.row, lineage)
            return written.row

    def _is_keyframe_due(self, written: _Written) -> bool:
        is_due = written.row.changes_since_keyframe >= self._keyframe_interval
        return written.is_new and is_due

    async def _discard_staged(self, staged: Staged | None) -> None:
        """The move takes a version's rows out of the staging table itself; this clears
        what a failed save left there."""
        if staged is None:
            return
        async with self._engine.begin() as connection:
            await discard_staged_rows(connection, staged.staging_key)

    async def write_handover(
        self, key: NetworkKey, handover: NetworkHandover, version_id: VersionId
    ) -> None:
        rows = await self._read_content_without_series(key, version_id)
        document = build_topology(key, rows.found.row, rows.components, rows.values)
        topology = build_version_to_write(document, HANDOVER_INLINE_LIMIT).document
        series = [row.row_id for row in rows.values if row.value_kind == SERIES]
        try:
            await asyncio.to_thread(
                write_handover_objects, self._attachment, handover, topology, series
            )
            await self._confirm_still_held(key, rows.found)
        except Exception:
            handover.discard()
            raise
        logger.debug("wrote the input handover for network %r (project %r)", key.name, key.project)

    async def write_input_series(
        self,
        key: NetworkKey,
        target: StoredObject,
        *,
        version_id: VersionId | None = None,
        selection: SeriesSelection | None = None,
    ) -> NetworkRecord:
        rows = await self._read_version_without_series(key, version_id)
        selected = [
            row.row_id
            for row in rows.list_input_series()
            if selection is None or selection.is_selected(_build_series_identity(row))
        ]
        try:
            await asyncio.to_thread(copy_series, self._attachment, target, selected)
            await self._confirm_still_held(key, rows.found)
        except Exception:
            target.discard()
            raise
        return build_network_record(key, rows.found.row, rows.component_counts)

    async def _confirm_still_held(self, key: NetworkKey, found: VersionAt) -> None:
        """A copy runs after its read's transaction ends, so a delete in between takes rows
        the copy then lacks. A deleted version never comes back, and its number is never
        given again."""
        number = found.row.version_number
        statement = select(VERSION.c.version_number).where(
            VERSION.c.network_id == found.row.network_id, VERSION.c.version_number == number
        )
        async with self._engine.connect() as connection:
            held = (await connection.execute(statement)).first()
        if held is None:
            raise_logged(logger, VersionNotFoundError(key, VersionId(str(number))))

    async def get_series_index(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SeriesIndex:
        rows = await self._read_version_without_series(key, version_id)
        held = sorted(
            HeldSeries(_build_series_identity(row), row.length)
            for row in rows.list_input_series()
            if row.length
        )
        record = build_network_record(key, rows.found.row, rows.component_counts)
        return SeriesIndex(record, tuple(held))

    async def _read_version_without_series(
        self, key: NetworkKey, version_id: VersionId | None
    ) -> _VersionRows:
        async with self._engine.begin() as connection:
            found = await _get_version_for_read(connection, key, version_id)
            values = await connection.execute(build_live_values_without_series_query(found.lineage))
            return await _read_version_rows(connection, found, list(values))

    async def _read_content_without_series(
        self, key: NetworkKey, version_id: VersionId | None
    ) -> _VersionRows:
        restore = SeriesRestore(self._attachment, self._archive)
        try:
            async with self._engine.begin() as connection:
                found = await _get_version_for_content(connection, key, version_id)
                read = _ValueRead(build_live_values_without_series_query, found.lineage)
                values = await _read_restored_values(connection, read, restore)
                return await _read_version_rows(connection, found, values)
        finally:
            await self._discard_restored(restore)

    async def _discard_restored(self, restore: SeriesRestore) -> None:
        if restore.is_staged:
            async with self._engine.begin() as connection:
                await discard_staged_rows(connection, restore.staging_key)

    async def get_version(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkVersion:
        restore = SeriesRestore(self._attachment, self._archive)
        try:
            async with self._engine.begin() as connection:
                found = await _get_version_for_content(connection, key, version_id)
                components = (
                    await connection.execute(build_live_rows_query(COMPONENTS, found.lineage))
                ).all()
                read = _ValueRead(build_live_values_query, found.lineage)
                values = await _read_restored_values(connection, read, restore)
        finally:
            await self._discard_restored(restore)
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
            network = await lock_network_for_read(connection, key)
            found = await get_version_at(connection, key, network, version_id)
            counts = (await connection.execute(build_component_count_query(found.lineage))).all()
        return build_network_record(
            key, found.row, {row.component_type: row.count for row in counts}
        )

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
            network = await lock_network_for_read(connection, key)
            where = VERSION.c.network_id == network.network_id
            rows = (await connection.execute(statement.where(where))).all()
        return list_selected_versions(
            [build_version_info(row) for row in rows],
            solved=solved,
            status=status,
            run_id=run_id,
            parent_version_id=parent_version_id,
        )

    async def delete(self, key: NetworkKey) -> None:
        async with self._engine.begin() as connection:
            network = await lock_network(connection, key)
            await connection.execute(
                delete(NETWORK).where(NETWORK.c.network_id == network.network_id)
            )
        logger.info("deleted network %r (project %r)", key.name, key.project)

    async def delete_version(self, key: NetworkKey, version_id: VersionId) -> None:
        async with self._engine.begin() as connection:
            network = await lock_network(connection, key)
            found = await _find_version_by_id(connection, key, network, version_id)
            refusal = await build_delete_refusal(connection, key, network, found.row)
            if refusal is not None:
                raise_logged(logger, refusal)
            await delete_version(connection, found.row)
        logger.info(
            "deleted version %s of network %r (project %r)", version_id, key.name, key.project
        )

    async def exists(self, key: NetworkKey) -> bool:
        async with self._engine.connect() as connection:
            found = await connection.execute(_select_network_id(key))
            return found.first() is not None

    async def list_records(self, project: str | ProjectModel | None = None) -> list[NetworkRecord]:
        statement = build_network_records_query()
        if project is not None:
            statement = statement.where(PROJECT.c.name == get_project_name(project))
        async with self._engine.connect() as connection:
            rows = (await connection.execute(statement)).all()
        return [
            build_network_record(NetworkKey(row.project, row.name), row, row.component_counts or {})
            for row in rows
        ]

    async def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]:
        statement = _select_keys()
        if project is not None:
            statement = statement.where(PROJECT.c.name == get_project_name(project))
        async with self._engine.connect() as connection:
            rows = (await connection.execute(statement)).all()
        return [NetworkKey(project=row.project, name=row.name) for row in rows]


class _ValueRead(NamedTuple):
    build_query: Callable[[Lineage], Select[Any]]
    lineage: Lineage

    async def read(self, connection: AsyncConnection) -> list[Row[Any]]:
        return list(await connection.execute(self.build_query(self.lineage)))


async def _get_version_for_read(
    connection: AsyncConnection, key: NetworkKey, version_id: VersionId | None
) -> VersionAt:
    network = await lock_network_for_read(connection, key)
    return await get_version_at(connection, key, network, version_id)


async def _get_version_for_content(
    connection: AsyncConnection, key: NetworkKey, version_id: VersionId | None
) -> VersionAt:
    found = await _get_version_for_read(connection, key, version_id)
    await update_last_accessed_at(connection, found.row)
    return found


async def _read_restored_values(
    connection: AsyncConnection, read: _ValueRead, restore: SeriesRestore
) -> list[Row[Any]]:
    values = await read.read(connection)
    archived = [row for row in values if row.is_archived]
    if not archived:
        return values
    await restore.restore(connection, archived)
    return await read.read(connection)


async def _read_version_rows(
    connection: AsyncConnection, found: VersionAt, values: list[Row[Any]]
) -> _VersionRows:
    components = await connection.execute(build_live_rows_query(COMPONENTS, found.lineage))
    counts = await connection.execute(build_component_count_query(found.lineage))
    counted = {row.component_type: row.count for row in counts}
    return _VersionRows(found, list(components), values, counted)


def _build_record_identity(key: NetworkKey, found: VersionAt) -> str:
    return f"{key.project}/{key.name} version {found.row.version_number}"


def _build_series_identity(row: Row[Any]) -> SeriesIdentity:
    return SeriesIdentity(row.component_type, row.component_name, row.attribute)


async def _write_version(
    connection: AsyncConnection,
    network: HeldNetwork,
    parent: VersionAt,
    request: UpdateRequest,
    staged: Staged | None,
) -> _Written:
    if isinstance(request.content, SolveResult):
        return await _write_run_version(connection, network, parent, request, staged)
    change, fields = await _build_person_change(connection, parent, request, staged)
    written = await create_version(connection, parent, fields, change)
    expected = _build_expected_number(request.expected_version_id, network)
    if not await update_current_version(connection, network, written, expected):
        current = VersionId(str(network.current_version_number))
        expected_id = request.expected_version_id or current
        raise_logged(logger, VersionConflictError(request.key, expected_id, current))
    return _Written(written, is_new=True)


def _build_written_lineage(parent: VersionAt, written: Row[Any]) -> Lineage:
    """A new version holds its parent's keyframe, so its segment is the parent's and itself."""
    segment = [written.version_number, *parent.lineage.segment]
    return Lineage(parent.lineage.network_id, parent.lineage.snapshot_id, segment)


async def _build_person_change(
    connection: AsyncConnection, parent: VersionAt, request: UpdateRequest, staged: Staged | None
) -> tuple[Change, VersionFields]:
    content = request.content
    if isinstance(content, NetworkModel):
        return await build_model_change(connection, parent, request, content)
    if isinstance(content, SeriesChange):
        assert staged is not None
        return await build_series_change(connection, parent, request, staged)
    if isinstance(content, TimestepsChange):
        return await build_sliced_change(connection, parent, request, content)
    return await build_change_without_outputs(connection, parent, request)


def _build_expected_number(expected_version_id: VersionId | None, network: HeldNetwork) -> int:
    """A guard naming no version this backend mints expects a number no version holds."""
    if expected_version_id is None:
        return network.current_version_number
    return as_version_number(expected_version_id) or 0


async def _write_run_version(
    connection: AsyncConnection,
    network: HeldNetwork,
    parent: VersionAt,
    request: UpdateRequest,
    staged: Staged | None,
) -> _Written:
    """A run's save never conflicts: it takes the current version only while its parent
    still holds it, and otherwise stays in the history."""
    assert isinstance(request.content, SolveResult)
    attempt = request.content.authored_by
    replayed = await _find_attempt_version(connection, network.network_id, attempt.attempt_id)
    if replayed is not None:
        return _Written(replayed, is_new=False)
    change, fields = await _build_run_change(connection, parent, request, staged)
    authored = replace(
        fields, authoring_run_id=attempt.run_id, authoring_attempt_id=attempt.attempt_id
    )
    written = await create_version(connection, parent, authored, change)
    await update_current_version(connection, network, written, parent.row.version_number)
    return _Written(written, is_new=True)


async def _build_run_change(
    connection: AsyncConnection, parent: VersionAt, request: UpdateRequest, staged: Staged | None
) -> tuple[Change, VersionFields]:
    if staged is None:
        return await build_change_without_outputs(connection, parent, request)
    return await build_solved_change(connection, parent, request, staged)


async def _find_attempt_version(
    connection: AsyncConnection, network_id: int, attempt_id: str
) -> Row[Any] | None:
    statement = select(VERSION).where(
        VERSION.c.network_id == network_id, VERSION.c.authoring_attempt_id == attempt_id
    )
    return (await connection.execute(statement)).first()


async def _find_version_by_id(
    connection: AsyncConnection, key: NetworkKey, network: HeldNetwork, version_id: VersionId
) -> VersionAt:
    """Unlike a read, ``latest`` names no version here."""
    number = as_version_number(version_id)
    found = None if number is None else await find_version(connection, network.network_id, number)
    if found is None:
        raise_logged(logger, VersionNotFoundError(key, version_id))
    return found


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


async def _create_network(
    connection: AsyncConnection, project_id: int, network: NetworkModel, created_at: datetime
) -> int:
    statement = (
        insert_or_ignore(NETWORK)
        .values(project_id=project_id, name=network.name, created_at=created_at)
        .values(current_version_number=FIRST_VERSION, last_version_number=FIRST_VERSION)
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
