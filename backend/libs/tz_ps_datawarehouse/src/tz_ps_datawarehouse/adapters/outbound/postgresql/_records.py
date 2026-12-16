"""The rows of the spine tables as the records the contracts answer, and the reads both
PostgreSQL adapters share."""

from __future__ import annotations

from typing import Any

from sqlalchemy import ColumnElement, Row, ScalarSelect, Select, case, func, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection
from tz_ps_models import (
    UNASSIGNED_PROJECT_TOKEN,
    AuthoringStep,
    CopiedFrom,
    NetworkKey,
    NetworkRecord,
    NetworkStatus,
    ProjectModel,
    ProjectRecord,
    VersionId,
    VersionInfo,
)

from tz_ps_datawarehouse.adapters.outbound._stored_project import ProjectTally, StoredProject
from tz_ps_datawarehouse.adapters.outbound.postgresql._labels import (
    COMPONENT_COUNT,
    COMPONENT_COUNTS,
    NETWORK_CREATED_AT,
    PROJECT_NAME,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._lineage import (
    VERSION_ROW_LINEAGE,
    build_component_count_query,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import NETWORK, PROJECT, VERSION

UNIQUE_VIOLATION = "23505"
FOREIGN_KEY_VIOLATION = "23503"
BYTE_ORDER = "C"
"""The collation that sorts names as Python sorts them, whatever the database's locale."""


def build_project_sort_name() -> ColumnElement[str]:
    """The project's name in byte order, with the reserved project under its token."""
    return case((PROJECT.c.name == "", UNASSIGNED_PROJECT_TOKEN), else_=PROJECT.c.name).collate(
        BYTE_ORDER
    )


def is_violation(error: IntegrityError, code: str) -> bool:
    return getattr(error.orig, "sqlstate", None) == code


PROJECT_COLUMNS = (
    PROJECT.c.name,
    PROJECT.c.description,
    PROJECT.c.created_at,
    PROJECT.c.updated_at,
)


def build_stored_project(row: Row[Any]) -> StoredProject:
    return StoredProject(
        project=ProjectModel(name=row.name, description=row.description),
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def build_project_record(row: Row[Any]) -> ProjectRecord:
    """``row`` is a row of ``select_projects``."""
    tally = None
    if row.network_count:
        tally = ProjectTally(row.network_count, row.newest_network_updated_at)
    return build_stored_project(row).build_record(tally)


def select_projects() -> Select[Any]:
    """Each project with its network count and the newest ``current_created_at`` of its
    networks, in the one statement."""
    return (
        select(
            *PROJECT_COLUMNS,
            func.count(NETWORK.c.network_id).label("network_count"),
            func.max(NETWORK.c.current_created_at).label("newest_network_updated_at"),
        )
        .select_from(PROJECT.outerjoin(NETWORK, NETWORK.c.project_id == PROJECT.c.project_id))
        .group_by(PROJECT.c.project_id)
    )


async def find_project_id(connection: AsyncConnection, name: str) -> int | None:
    return (await connection.execute(_select_project_id(name))).scalar()


async def share_project_row(connection: AsyncConnection, name: str) -> int | None:
    """In key-share mode: a rename or delete of the project waits for this write, and this
    write waits for one already running and then finds the project gone."""
    # read=True: key_share alone renders FOR NO KEY UPDATE, which serialises every network.
    statement = _select_project_id(name).with_for_update(read=True, key_share=True)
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
    return [build_network_record(NetworkKey(project_name, row.name), row) for row in rows]


def build_network_records_query() -> Select[Any]:
    """Each network at its current version, by project and then name."""
    return _select_network_records().where(
        VERSION.c.version_number == NETWORK.c.current_version_number
    )


def build_network_record_query(network_id: int, version_number: int) -> Select[Any]:
    return _select_network_records().where(
        VERSION.c.network_id == network_id, VERSION.c.version_number == version_number
    )


def _select_network_records() -> Select[Any]:
    """One statement, so a save between two reads cannot pair one version's row with
    another's counts."""
    return (
        select(
            PROJECT.c.name.label(PROJECT_NAME),
            NETWORK.c.name,
            NETWORK.c.created_at.label(NETWORK_CREATED_AT),
            build_component_counts_query().label(COMPONENT_COUNTS),
            *VERSION.c,
        )
        .join(VERSION, VERSION.c.network_id == NETWORK.c.network_id)
        .join(PROJECT, PROJECT.c.project_id == NETWORK.c.project_id)
        .order_by(PROJECT.c.name.collate(BYTE_ORDER), NETWORK.c.name.collate(BYTE_ORDER))
    )


def build_component_counts_query() -> ScalarSelect[Any]:
    """The counts of the enclosing statement's ``version`` row, as one JSON object."""
    counted = build_component_count_query(VERSION_ROW_LINEAGE).subquery("counted")
    aggregated = func.jsonb_object_agg(
        counted.c.component_type, counted.c[COMPONENT_COUNT], type_=JSONB
    )
    return select(aggregated).scalar_subquery()


def build_network_record(key: NetworkKey, row: Row[Any]) -> NetworkRecord:
    """``row`` is a row of a network records query."""
    return NetworkRecord(
        key=key,
        framework_name=row.framework_name,
        created_at=row._mapping[NETWORK_CREATED_AT],
        metadata=row.metadata,
        version=build_version_info(row),
        timesteps=tuple(row.timesteps),
        constraints=tuple(row.constraints),
        derived_values=tuple(row.derived_values),
        dimensions=tuple(row.dimensions or ()),
        description=row.network_description,
        component_counts=row._mapping[COMPONENT_COUNTS] or {},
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
        authoring_step=_build_authoring_step(row),
        status=NetworkStatus(row.status),
    )


def _build_authoring_step(row: Row[Any]) -> AuthoringStep | None:
    if row.authoring_step_key is None:
        return None
    return AuthoringStep(
        workflow_run_id=row.authoring_workflow_run_id, step_key=row.authoring_step_key
    )


def _build_copied_from(row: Row[Any]) -> CopiedFrom | None:
    if row.copied_from_project is None:
        return None
    return CopiedFrom(
        project=row.copied_from_project,
        network=row.copied_from_network,
        version_id=VersionId(row.copied_from_version_id),
    )
