"""The rows of the spine tables as the records the contracts answer, and the reads both
PostgreSQL adapters share."""

from __future__ import annotations

from typing import Any

from sqlalchemy import Row, Select, and_, any_, exists, func, or_, select
from sqlalchemy.dialects.postgresql import JSONB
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

from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import (
    COMPONENT,
    COMPONENT_REMOVAL,
    NETWORK,
    PROJECT,
    SNAPSHOT,
    SNAPSHOT_COMPONENT,
    VERSION,
)

UNIQUE_VIOLATION = "23505"
FOREIGN_KEY_VIOLATION = "23503"
BYTE_ORDER = "C"
"""The collation that sorts names as Python sorts them, whatever the database's locale."""

# The labels of the columns a query adds to its rows.
PROJECT_NAME = "project_name"
NETWORK_CREATED_AT = "network_created_at"
COMPONENT_COUNTS = "component_counts"
COMPONENT_COUNT = "component_count"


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
    statement = build_network_records_query().where(NETWORK.c.project_id == project_id)
    rows = (await connection.execute(statement)).all()
    return [
        build_network_record(
            NetworkKey(project_name, row.name), row, row._mapping[COMPONENT_COUNTS] or {}
        )
        for row in rows
    ]


def build_network_records_query() -> Select[Any]:
    """Each network at its current version, by project and then name, in one statement, so
    a save between two reads cannot pair one version's row with another's counts."""
    current = and_(
        VERSION.c.network_id == NETWORK.c.network_id,
        VERSION.c.version_number == NETWORK.c.current_version_number,
    )
    return (
        select(
            PROJECT.c.name.label(PROJECT_NAME),
            NETWORK.c.name,
            NETWORK.c.created_at.label(NETWORK_CREATED_AT),
            _build_current_component_count_query().label(COMPONENT_COUNTS),
            *VERSION.c,
        )
        .join(VERSION, current)
        .join(PROJECT, PROJECT.c.project_id == NETWORK.c.project_id)
        .order_by(PROJECT.c.name.collate(BYTE_ORDER), NETWORK.c.name.collate(BYTE_ORDER))
    )


def _build_current_component_count_query() -> Any:
    """The live components of the enclosing statement's ``version`` row: its keyframe's,
    plus those its ancestors added since, less those they removed since. An ancestor is
    newer than the keyframe exactly when its number is higher, because a version's number
    is always above its parent's."""
    keyframe_number = (
        select(SNAPSHOT.c.version_number)
        .where(SNAPSHOT.c.snapshot_id == VERSION.c.keyframe_snapshot_id)
        .correlate(VERSION)
        .scalar_subquery()
    )
    removed = (
        exists()
        .where(
            COMPONENT_REMOVAL.c.row_id == COMPONENT.c.row_id,
            COMPONENT_REMOVAL.c.removed_in == any_(VERSION.c.ancestors),
            COMPONENT_REMOVAL.c.removed_in > keyframe_number,
        )
        .correlate(VERSION, COMPONENT)
    )
    in_keyframe = COMPONENT.c.row_id.in_(
        select(SNAPSHOT_COMPONENT.c.row_id)
        .where(SNAPSHOT_COMPONENT.c.snapshot_id == VERSION.c.keyframe_snapshot_id)
        .correlate(VERSION)
    )
    added_since = and_(
        COMPONENT.c.added_in == any_(VERSION.c.ancestors), COMPONENT.c.added_in > keyframe_number
    )
    counted = (
        select(COMPONENT.c.component_type, func.count().label(COMPONENT_COUNT))
        .where(COMPONENT.c.network_id == VERSION.c.network_id)
        .where(or_(in_keyframe, added_since), ~removed)
        .where(COMPONENT.c.component_type != "")
        .group_by(COMPONENT.c.component_type)
        .correlate(VERSION)
        .subquery("counted")
    )
    aggregated = func.jsonb_object_agg(
        counted.c.component_type, counted.c[COMPONENT_COUNT], type_=JSONB
    )
    return select(aggregated).scalar_subquery()


def build_network_record(
    key: NetworkKey, row: Row[Any], component_counts: dict[str, int]
) -> NetworkRecord:
    """``row`` is a version row, with its network's creation time as ``NETWORK_CREATED_AT``."""
    return NetworkRecord(
        key=key,
        framework_name=row.framework_name,
        created_at=row._mapping[NETWORK_CREATED_AT],
        metadata=row.metadata,
        version=build_version_info(row),
        timesteps=tuple(row.timesteps),
        description=row.network_description,
        component_counts=component_counts,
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
