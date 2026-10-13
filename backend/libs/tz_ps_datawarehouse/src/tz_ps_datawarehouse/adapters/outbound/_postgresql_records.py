"""The rows of the spine tables as the records the contracts answer, and the reads both
PostgreSQL adapters share."""

from __future__ import annotations

from typing import Any

from sqlalchemy import Row, Select, and_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection
from tz_ps_models import (
    CopiedFrom,
    NetworkKey,
    NetworkRecord,
    NetworkStatus,
    ProjectModel,
    ProjectRecord,
    VersionId,
    VersionInfo,
)

from tz_ps_datawarehouse.adapters.outbound._postgresql_schema import NETWORK, PROJECT, VERSION

UNIQUE_VIOLATION = "23505"
FOREIGN_KEY_VIOLATION = "23503"
BYTE_ORDER = "C"
"""The collation that sorts names as Python sorts them, whatever the database's locale."""


def is_violation(error: IntegrityError, code: str) -> bool:
    return getattr(error.orig, "sqlstate", None) == code


PROJECT_COLUMNS = (
    PROJECT.c.name,
    PROJECT.c.description,
    PROJECT.c.created_at,
    PROJECT.c.updated_at,
)


def build_project_record(row: Row[Any]) -> ProjectRecord:
    return ProjectRecord(
        project=ProjectModel(name=row.name, description=row.description),
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def select_projects() -> Select[Any]:
    return select(*PROJECT_COLUMNS)


async def find_project_id(connection: AsyncConnection, name: str) -> int | None:
    return (await connection.execute(_select_project_id(name))).scalar()


async def share_project_row(connection: AsyncConnection, name: str) -> int | None:
    """In key-share mode: a rename or delete of the project waits for this write, and this
    write waits for one already running and then finds the project gone."""
    statement = _select_project_id(name).with_for_update(key_share=True)
    return (await connection.execute(statement)).scalar()


async def lock_project_row(connection: AsyncConnection, name: str) -> int | None:
    return (await connection.execute(_select_project_id(name).with_for_update())).scalar()


def _select_project_id(name: str) -> Select[int]:
    return select(PROJECT.c.project_id).where(PROJECT.c.name == name)


async def list_network_records(
    connection: AsyncConnection, project_id: int, project_name: str
) -> list[NetworkRecord]:
    statement = (
        _select_current_versions()
        .where(NETWORK.c.project_id == project_id)
        .order_by(NETWORK.c.name.collate(BYTE_ORDER))
    )
    rows = (await connection.execute(statement)).all()
    return [_build_network_record(project_name, row) for row in rows]


def _select_current_versions() -> Select[Any]:
    current = and_(
        VERSION.c.network_id == NETWORK.c.network_id,
        VERSION.c.version_number == NETWORK.c.current_version_number,
    )
    return select(
        NETWORK.c.name,
        NETWORK.c.created_at.label("network_created_at"),
        *VERSION.c,
    ).join(VERSION, current)


def _build_network_record(project_name: str, row: Row[Any]) -> NetworkRecord:
    return NetworkRecord(
        key=NetworkKey(project=project_name, name=row.name),
        framework_name=row.framework_name,
        created_at=row.network_created_at,
        metadata=row.metadata,
        version=build_version_info(row),
        timesteps=tuple(row.timesteps),
        description=row.network_description,
    )


def build_version_info(row: Row[Any]) -> VersionInfo:
    parent = row.parent_version_number
    return VersionInfo(
        version_id=VersionId(str(row.version_number)),
        version_number=row.version_number,
        title=row.title,
        description=row.description,
        created_at=row.created_at,
        parent_version_id=None if parent is None else VersionId(str(parent)),
        authoring_run_id=row.authoring_run_id,
        restored_from=None if row.restored_from is None else VersionId(row.restored_from),
        copied_from=_build_copied_from(row),
        authoring_import_id=row.authoring_import_id,
        status=NetworkStatus(row.status),
    )


def _build_copied_from(row: Row[Any]) -> CopiedFrom | None:
    if row.copied_from_project is None:
        return None
    return CopiedFrom(
        project=row.copied_from_project,
        network=row.copied_from_network,
        version_id=VersionId(row.copied_from_version_id),
    )
