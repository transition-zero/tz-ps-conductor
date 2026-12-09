"""The PostgreSQL WorkflowWarehouse: a ``workflow`` row holds the current version, and a
``workflow_version`` row each version.

A version's module is not a column. This kind keeps no file of its own, so the text goes
to the object store, under a key that is its own hash, and the row keeps the hash. A
repeat writes equal bytes, so a retry is free and a run of a stored version shares the
save's object.

A write moves the workflow's current version with one UPDATE whose WHERE clause carries
the guard, so no lock is needed and a save that lost the race changes no row. The version
row is inserted after that UPDATE and in its transaction.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any, NoReturn

from sqlalchemy import Row, Select, delete, insert, select, update
from sqlalchemy.dialects.postgresql import insert as insert_or_ignore
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine
from tz_ps_models import (
    VersionId,
    WorkflowCopiedFrom,
    WorkflowKey,
    WorkflowRecord,
    WorkflowSave,
    WorkflowVersionInfo,
    build_workflow_code_key,
    hash_workflow_code,
    validate_storable_text,
)
from tz_ps_ports import ObjectNotFoundError, ObjectStore

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound.postgresql._records import (
    BYTE_ORDER,
    UNIQUE_VIOLATION,
    find_project_id,
    is_violation,
    share_project_row,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import (
    PROJECT,
    WORKFLOW,
    WORKFLOW_VERSION,
)
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
    ProjectNotFoundError,
    VersionNotFoundError,
    WorkflowAlreadyExistsError,
    WorkflowChangedError,
    WorkflowNotFoundError,
)
from tz_ps_datawarehouse.workflow_warehouse import AsyncWorkflowWarehouse

logger = logging.getLogger(__name__)

_VERSION_COLUMNS = (
    WORKFLOW_VERSION.c.version_id,
    WORKFLOW_VERSION.c.version_number,
    WORKFLOW_VERSION.c.title,
    WORKFLOW_VERSION.c.description,
    WORKFLOW_VERSION.c.created_at,
    WORKFLOW_VERSION.c.code_hash,
    WORKFLOW_VERSION.c.parent_version_id,
    WORKFLOW_VERSION.c.author,
    WORKFLOW_VERSION.c.restored_from,
    WORKFLOW_VERSION.c.copied_from_project,
    WORKFLOW_VERSION.c.copied_from_workflow,
    WORKFLOW_VERSION.c.copied_from_version_id,
)


class PostgresqlWorkflowWarehouse(AsyncWorkflowWarehouse):
    def __init__(self, engine: AsyncEngine, object_store: ObjectStore) -> None:
        self._engine = engine
        self._object_store = object_store

    async def add(
        self, workflow: WorkflowSave, *, copied_from: WorkflowCopiedFrom | None = None
    ) -> WorkflowRecord:
        key = workflow.key
        now = datetime.now(UTC)
        version = _build_version(workflow, number=1, created_at=now, copied_from=copied_from)
        await self._write_code(workflow.code)
        async with self._engine.begin() as connection:
            # Shared, not a plain read: a project delete that commits between the lookup
            # and the insert would fail the foreign key as the driver's own error, where
            # this package answers ProjectNotFoundError. The network save holds it too.
            project_id = await share_project_row(connection, key.project)
            if project_id is None:
                raise_logged(logger, ProjectNotFoundError(key.project))
            # One guarded statement, not a read and then a write: two adds that overlap
            # would both pass a lookup, and the second would raise the driver's
            # IntegrityError rather than this package's own error.
            workflow_id = (
                await connection.execute(
                    insert_or_ignore(WORKFLOW)
                    .values(
                        project_id=project_id,
                        name=key.name,
                        created_at=now,
                        current_version_number=1,
                        current_version_id=version.version_id,
                    )
                    .on_conflict_do_nothing(index_elements=[WORKFLOW.c.project_id, WORKFLOW.c.name])
                    .returning(WORKFLOW.c.workflow_id)
                )
            ).scalar()
            if workflow_id is None:
                raise_logged(logger, WorkflowAlreadyExistsError(key))
            await _write_version(connection, workflow_id, version)
            return WorkflowRecord(key=key, created_at=now, version=version, version_count=1)

    async def save(
        self,
        workflow: WorkflowSave,
        *,
        expected_version_id: VersionId,
        moved_from: str | None = None,
    ) -> WorkflowRecord:
        await self._write_code(workflow.code)
        if moved_from is not None and moved_from != workflow.key.name:
            return await self._save_under_another_name(
                workflow, WorkflowKey(workflow.key.project, moved_from), expected_version_id
            )
        async with self._engine.begin() as connection:
            held = await _read(connection, workflow.key)
            return await _append(connection, held, _build_next(held, workflow), expected_version_id)

    async def _save_under_another_name(
        self, workflow: WorkflowSave, source: WorkflowKey, expected_version_id: VersionId
    ) -> WorkflowRecord:
        """The move and the new version in one transaction, so neither can happen without
        the other."""
        try:
            return await self._save_under_another_name_in_one_transaction(
                workflow, source, expected_version_id
            )
        except IntegrityError as taken:
            if not is_violation(taken, UNIQUE_VIOLATION):
                raise
            # Two writers onto one free name: each read the name as free before either
            # committed, so the unique index is what refuses the second.
            raise_logged(logger, WorkflowAlreadyExistsError(workflow.key), taken)

    async def _save_under_another_name_in_one_transaction(
        self, workflow: WorkflowSave, source: WorkflowKey, expected_version_id: VersionId
    ) -> WorkflowRecord:
        async with self._engine.begin() as connection:
            held = await _read(connection, source)
            # After the source lookup, so an absent source still reports itself first.
            validate_storable_text(workflow.key.name)
            version = _build_next(held, workflow)
            await _rename_the_row(
                connection, source, held, workflow.key.name, expected_version_id, saved=version
            )
            await _write_version(connection, held.workflow_id, version)
            return WorkflowRecord(
                key=workflow.key,
                created_at=held.created_at,
                version=version,
                version_count=version.version_number,
            )

    async def get(
        self, key: WorkflowKey, *, version_id: VersionId = VersionId.LATEST
    ) -> WorkflowRecord:
        async with self._engine.connect() as connection:
            held = await _read(connection, key)
            wanted = held.current_version_id if version_id == VersionId.LATEST else version_id
            version = await _read_version(connection, key, held.workflow_id, VersionId(wanted))
            return _build_record(key, held, version)

    async def read_code(self, key: WorkflowKey, *, version_id: VersionId = VersionId.LATEST) -> str:
        record = await self.get(key, version_id=version_id)
        return await asyncio.to_thread(self._read_code, record.version.code_hash)

    async def exists(self, key: WorkflowKey) -> bool:
        async with self._engine.connect() as connection:
            project_id = await find_project_id(connection, key.project)
            if project_id is None:
                return False
            return await _find_workflow_id(connection, project_id, key.name) is not None

    async def list(self, project: str | None = None) -> Sequence[WorkflowRecord]:
        statement = (
            select(
                PROJECT.c.name.label("project_name"),
                WORKFLOW.c.name.label("workflow_name"),
                # Named apart: WORKFLOW_VERSION also has a created_at, and the row would
                # otherwise answer the workflow's for the version's.
                WORKFLOW.c.created_at.label("workflow_created_at"),
                *_VERSION_COLUMNS,
            )
            .select_from(
                WORKFLOW.join(PROJECT, PROJECT.c.project_id == WORKFLOW.c.project_id).join(
                    WORKFLOW_VERSION,
                    (WORKFLOW_VERSION.c.workflow_id == WORKFLOW.c.workflow_id)
                    & (WORKFLOW_VERSION.c.version_id == WORKFLOW.c.current_version_id),
                )
            )
            .order_by(PROJECT.c.name.collate(BYTE_ORDER), WORKFLOW.c.name.collate(BYTE_ORDER))
        )
        if project is not None:
            statement = statement.where(PROJECT.c.name == project)
        async with self._engine.connect() as connection:
            rows = (await connection.execute(statement)).all()
        return tuple(_build_listed_record(row) for row in rows)

    async def list_versions(self, key: WorkflowKey) -> Sequence[WorkflowVersionInfo]:
        async with self._engine.connect() as connection:
            held = await _read(connection, key)
            rows = (
                await connection.execute(
                    select(*_VERSION_COLUMNS)
                    .where(WORKFLOW_VERSION.c.workflow_id == held.workflow_id)
                    .order_by(WORKFLOW_VERSION.c.version_number)
                )
            ).all()
        return tuple(_build_version_info(row) for row in rows)

    async def delete(self, key: WorkflowKey) -> None:
        async with self._engine.begin() as connection:
            # One statement carrying the key, so a deleter that waits on another's lock
            # and then finds the row gone reports that, rather than a silent success.
            # The version rows go with it, through the foreign key's ON DELETE CASCADE.
            removed = (
                await connection.execute(
                    delete(WORKFLOW)
                    .where(
                        WORKFLOW.c.project_id
                        == select(PROJECT.c.project_id)
                        .where(PROJECT.c.name == key.project)
                        .scalar_subquery(),
                        WORKFLOW.c.name == key.name,
                    )
                    .returning(WORKFLOW.c.workflow_id)
                )
            ).scalar()
            if removed is None:
                raise_logged(logger, WorkflowNotFoundError(key))

    async def rename(
        self, key: WorkflowKey, new_name: str, *, expected_version_id: VersionId
    ) -> WorkflowRecord:
        try:
            return await self._rename_in_one_transaction(key, new_name, expected_version_id)
        except IntegrityError as taken:
            if not is_violation(taken, UNIQUE_VIOLATION):
                raise
            # Two renames onto one free name: each read the name as free before either
            # committed, so the unique index is what refuses the second.
            raise_logged(
                logger, WorkflowAlreadyExistsError(WorkflowKey(key.project, new_name)), taken
            )

    async def _rename_in_one_transaction(
        self, key: WorkflowKey, new_name: str, expected_version_id: VersionId
    ) -> WorkflowRecord:
        async with self._engine.begin() as connection:
            held = await _read(connection, key)
            # After the source lookup, so an absent source still reports itself first.
            validate_storable_text(new_name)
            if new_name == key.name:
                _validate_current(key, held, expected_version_id)
            else:
                await _rename_the_row(connection, key, held, new_name, expected_version_id)
            current = VersionId(held.current_version_id)
            version = await _read_version(connection, key, held.workflow_id, current)
            return _build_record(WorkflowKey(key.project, new_name), held, version)

    async def restore_version(
        self,
        key: WorkflowKey,
        version_id: VersionId,
        *,
        expected_version_id: VersionId,
        title: str | None = None,
    ) -> WorkflowRecord:
        async with self._engine.begin() as connection:
            held = await _read(connection, key)
            wanted = held.current_version_id if version_id == VersionId.LATEST else version_id
            restored = await _read_version(connection, key, held.workflow_id, VersionId(wanted))
            # The one stored-text check, on the caller's title. It runs after the
            # version lookup so an absent version still reports itself first, and
            # before the current-version guard, as the rename orders the same two.
            if title is not None:
                validate_storable_text(title)
            if restored.version_id == held.current_version_id:
                _validate_current(key, held, expected_version_id)
                return _build_record(key, held, restored)
            # Through the checked reader, so a restore cannot make current a version whose
            # module the object store no longer holds.
            await asyncio.to_thread(self._read_code, restored.code_hash)
            version = WorkflowVersionInfo(
                version_id=_build_version_id(),
                version_number=held.current_version_number + 1,
                title=restored.title if title is None else title,
                description=restored.description,
                created_at=datetime.now(UTC),
                code_hash=restored.code_hash,
                parent_version_id=VersionId(held.current_version_id),
                restored_from=restored.version_id,
            )
            return await _append(connection, held, version, expected_version_id)

    async def _write_code(self, code: str) -> None:
        """Before the row, so no readable version names a module that is absent. A failed
        write of the row leaves an object nothing names, which the delete rule of #956,
        decision 11 keeps anyway."""
        await asyncio.to_thread(_write_code_object, self._object_store, code)

    def _read_code(self, code_hash: str) -> str:
        key = build_workflow_code_key(code_hash)
        try:
            stream = self._object_store.open_for_read_seekable(key)
        except ObjectNotFoundError as missing:
            raise_logged(logger, CorruptRecordError(key), missing)
        with stream:
            content = stream.read()
        # The hash goes first, so bytes that are not UTF-8 read as a changed module.
        if hashlib.sha256(content).hexdigest() != code_hash:
            raise_logged(logger, CorruptRecordError(key))
        return content.decode("utf-8")


def _write_code_object(object_store: ObjectStore, code: str) -> None:
    with object_store.open_for_write(build_workflow_code_key(hash_workflow_code(code))) as stream:
        stream.write(code.encode("utf-8"))


async def _append(
    connection: AsyncConnection,
    held: Row[Any],
    version: WorkflowVersionInfo,
    expected: VersionId,
) -> WorkflowRecord:
    """Moves current first, guarded. Only the writer whose UPDATE matched can go on to take
    the next version number, so the insert below cannot collide. The name is in the guard
    because a rename keeps the version id: without it this writes to the renamed workflow
    and answers a record under the name the caller asked for."""
    key = WorkflowKey(held.project_name, held.name)
    moved = await connection.execute(
        update(WORKFLOW)
        .where(
            WORKFLOW.c.workflow_id == held.workflow_id,
            WORKFLOW.c.name == held.name,
            WORKFLOW.c.current_version_id == expected,
        )
        .values(
            current_version_number=version.version_number,
            current_version_id=version.version_id,
        )
    )
    if moved.rowcount == 0:
        await _validate_the_append(connection, key, held, expected)
    await _write_version(connection, held.workflow_id, version)
    return WorkflowRecord(
        key=key,
        created_at=held.created_at,
        version=version,
        version_count=version.version_number,
    )


async def _rename_the_row(
    connection: AsyncConnection,
    key: WorkflowKey,
    held: Row[Any],
    new_name: str,
    expected: VersionId,
    saved: WorkflowVersionInfo | None = None,
) -> None:
    """One guarded UPDATE, so a move that lost its race, or onto a name the project holds,
    changes no row. The source name is in the guard because a rename keeps the version id:
    without it the guard still matches a row another rename already moved.

    ``saved`` is the version a save that moves the workflow appends, and makes the move and
    the version one statement, so neither can happen without the other.
    """
    taken = WORKFLOW.alias("taken")
    moved = await connection.execute(
        update(WORKFLOW)
        .where(
            WORKFLOW.c.workflow_id == held.workflow_id,
            WORKFLOW.c.name == key.name,
            WORKFLOW.c.current_version_id == expected,
            ~select(taken.c.workflow_id)
            .where(taken.c.project_id == held.project_id, taken.c.name == new_name)
            .exists(),
        )
        .values(_build_moved_values(new_name, saved))
    )
    if moved.rowcount == 0:
        await _validate_the_rename(connection, key, held, new_name, expected)


def _build_moved_values(new_name: str, saved: WorkflowVersionInfo | None) -> dict[str, Any]:
    if saved is None:
        return {"name": new_name}
    return {
        "name": new_name,
        "current_version_number": saved.version_number,
        "current_version_id": saved.version_id,
    }


async def _validate_the_rename(
    connection: AsyncConnection,
    key: WorkflowKey,
    held: Row[Any],
    new_name: str,
    expected: VersionId,
) -> NoReturn:
    """The UPDATE matched no row, so another rename moved the source away, the project
    holds ``new_name``, the workflow moved on, or it was deleted meanwhile.

    The absent source is answered first, as the port says. A source name that no longer
    names this ``workflow_id`` is absent: two renames of one source onto one name leave
    the loser's own row under ``new_name``, which the taken-name check would report as a
    name the project holds.
    """
    if await _find_workflow_id(connection, held.project_id, key.name) != held.workflow_id:
        raise_logged(logger, WorkflowNotFoundError(key))
    if await _find_workflow_id(connection, held.project_id, new_name) is not None:
        raise_logged(logger, WorkflowAlreadyExistsError(WorkflowKey(key.project, new_name)))
    if await _read_current_version_id(connection, held.workflow_id) == expected:
        # The name was taken when the UPDATE ran and is free again, because a delete of it
        # committed between the two. The version is the one the caller named, so the taken
        # name is what refused this move.
        raise_logged(logger, WorkflowAlreadyExistsError(WorkflowKey(key.project, new_name)))
    await _validate_current_version(connection, key, held.workflow_id, expected)


async def _validate_the_append(
    connection: AsyncConnection, key: WorkflowKey, held: Row[Any], expected: VersionId
) -> NoReturn:
    """The UPDATE matched no row, so a rename moved the workflow away from the name the
    caller named, the workflow moved on, or it was deleted meanwhile."""
    if await _find_workflow_id(connection, held.project_id, key.name) is None:
        raise_logged(logger, WorkflowNotFoundError(key))
    await _validate_current_version(connection, key, held.workflow_id, expected)


async def _validate_current_version(
    connection: AsyncConnection, key: WorkflowKey, workflow_id: int, expected: VersionId
) -> NoReturn:
    """The UPDATE matched no row, so the workflow moved on, or it was deleted meanwhile."""
    found = await _read_current_version_id(connection, workflow_id)
    if found is None:
        raise_logged(logger, WorkflowNotFoundError(key))
    raise_logged(logger, WorkflowChangedError(key, expected, VersionId(found)))


async def _read_current_version_id(connection: AsyncConnection, workflow_id: int) -> str | None:
    return (
        await connection.execute(
            select(WORKFLOW.c.current_version_id).where(WORKFLOW.c.workflow_id == workflow_id)
        )
    ).scalar()


async def _write_version(
    connection: AsyncConnection, workflow_id: int, version: WorkflowVersionInfo
) -> None:
    copied = version.copied_from
    await connection.execute(
        insert(WORKFLOW_VERSION).values(
            workflow_id=workflow_id,
            version_number=version.version_number,
            version_id=version.version_id,
            title=version.title,
            description=version.description,
            created_at=version.created_at,
            code_hash=version.code_hash,
            parent_version_id=version.parent_version_id,
            author=version.author,
            restored_from=version.restored_from,
            copied_from_project=None if copied is None else copied.project,
            copied_from_workflow=None if copied is None else copied.workflow,
            copied_from_version_id=None if copied is None else copied.version_id,
        )
    )


def _build_held_query(key: WorkflowKey) -> Select[Any]:
    return (
        select(
            WORKFLOW.c.workflow_id,
            WORKFLOW.c.project_id,
            WORKFLOW.c.name,
            WORKFLOW.c.created_at,
            WORKFLOW.c.current_version_number,
            WORKFLOW.c.current_version_id,
            PROJECT.c.name.label("project_name"),
        )
        .select_from(WORKFLOW.join(PROJECT, PROJECT.c.project_id == WORKFLOW.c.project_id))
        .where(PROJECT.c.name == key.project, WORKFLOW.c.name == key.name)
    )


async def _read(connection: AsyncConnection, key: WorkflowKey) -> Row[Any]:
    row: Row[Any] | None = (await connection.execute(_build_held_query(key))).first()
    if row is None:
        raise_logged(logger, WorkflowNotFoundError(key))
    return row


async def _read_version(
    connection: AsyncConnection, key: WorkflowKey, workflow_id: int, version_id: VersionId
) -> WorkflowVersionInfo:
    row = (
        await connection.execute(
            select(*_VERSION_COLUMNS).where(
                WORKFLOW_VERSION.c.workflow_id == workflow_id,
                WORKFLOW_VERSION.c.version_id == version_id,
            )
        )
    ).first()
    if row is None:
        raise_logged(logger, VersionNotFoundError(key, version_id))
    return _build_version_info(row)


async def _find_workflow_id(connection: AsyncConnection, project_id: int, name: str) -> int | None:
    statement = select(WORKFLOW.c.workflow_id).where(
        WORKFLOW.c.project_id == project_id, WORKFLOW.c.name == name
    )
    return (await connection.execute(statement)).scalar()


def _validate_current(key: WorkflowKey, held: Row[Any], expected: VersionId) -> None:
    current = VersionId(held.current_version_id)
    if expected != current:
        raise_logged(logger, WorkflowChangedError(key, expected, current))


def _build_record(key: WorkflowKey, held: Row[Any], version: WorkflowVersionInfo) -> WorkflowRecord:
    return WorkflowRecord(
        key=key,
        created_at=held.created_at,
        version=version,
        version_count=held.current_version_number,
    )


def _build_listed_record(row: Any) -> WorkflowRecord:
    """``version_count`` is the current version's number, because a workflow's history is
    one straight line and the current version is always its last."""
    version = _build_version_info(row)
    return WorkflowRecord(
        key=WorkflowKey(row.project_name, row.workflow_name),
        created_at=row.workflow_created_at,
        version=version,
        version_count=version.version_number,
    )


def _build_version_info(row: Any) -> WorkflowVersionInfo:
    """``row`` holds the columns of ``_VERSION_COLUMNS``, whatever else it also holds."""
    copied = (
        None
        if row.copied_from_version_id is None
        else WorkflowCopiedFrom(
            project=row.copied_from_project,
            workflow=row.copied_from_workflow,
            version_id=VersionId(row.copied_from_version_id),
        )
    )
    return WorkflowVersionInfo(
        version_id=VersionId(row.version_id),
        version_number=row.version_number,
        title=row.title,
        description=row.description,
        created_at=row.created_at,
        code_hash=row.code_hash,
        parent_version_id=(
            None if row.parent_version_id is None else VersionId(row.parent_version_id)
        ),
        author=row.author,
        restored_from=None if row.restored_from is None else VersionId(row.restored_from),
        copied_from=copied,
    )


def _build_next(held: Row[Any], workflow: WorkflowSave) -> WorkflowVersionInfo:
    return _build_version(
        workflow,
        number=held.current_version_number + 1,
        created_at=datetime.now(UTC),
        parent_version_id=VersionId(held.current_version_id),
    )


def _build_version(
    workflow: WorkflowSave,
    *,
    number: int,
    created_at: datetime,
    parent_version_id: VersionId | None = None,
    copied_from: WorkflowCopiedFrom | None = None,
) -> WorkflowVersionInfo:
    return WorkflowVersionInfo(
        version_id=_build_version_id(),
        version_number=number,
        title=workflow.title,
        description=workflow.description,
        created_at=created_at,
        code_hash=workflow.code_hash,
        parent_version_id=parent_version_id,
        copied_from=copied_from,
    )


def _build_version_id() -> VersionId:
    return VersionId(uuid.uuid4().hex)
