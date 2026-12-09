from __future__ import annotations

import logging
from datetime import UTC, datetime

from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.dialects.postgresql import insert as insert_or_ignore
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine
from tz_ps_models import NetworkRecord, ProjectAlias, ProjectModel, ProjectRecord

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._project_name import get_project_name
from tz_ps_datawarehouse.adapters.outbound._stored_project import StoredProject
from tz_ps_datawarehouse.adapters.outbound.postgresql._deleted_networks import (
    build_hide_statement,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._records import (
    BYTE_ORDER,
    UNIQUE_VIOLATION,
    build_project_record,
    find_project_id,
    is_violation,
    list_network_records,
    lock_project_row,
    select_projects,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import (
    NETWORK,
    PROJECT,
    PROJECT_ALIAS,
    WORKFLOW,
)
from tz_ps_datawarehouse.errors import (
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectHasWorkflowsError,
    ProjectNotFoundError,
)
from tz_ps_datawarehouse.warehouse import (
    AsyncProjectWarehouse,
    find_renamed_project,
    validate_renameable,
)

logger = logging.getLogger(__name__)


class PostgresqlProjectWarehouse(AsyncProjectWarehouse):
    def __init__(self, engine: AsyncEngine) -> None:
        self._engine = engine

    async def create(self, project: ProjectModel) -> ProjectRecord:
        now = datetime.now(UTC)
        statement = (
            insert_or_ignore(PROJECT)
            .values(name=project.name, description=project.description)
            .values(created_at=now, updated_at=now)
            .on_conflict_do_nothing(index_elements=[PROJECT.c.name])
            .returning(PROJECT.c.project_id)
        )
        async with self._engine.begin() as connection:
            if (await connection.execute(statement)).first() is None:
                raise_logged(logger, ProjectAlreadyExistsError(project.name))
        logger.info("created project %r", project.name)
        return StoredProject(project=project, created_at=now, updated_at=now).build_record(None)

    async def update(self, project: ProjectModel) -> ProjectRecord:
        statement = (
            update(PROJECT)
            .where(PROJECT.c.name == project.name)
            .values(description=project.description, updated_at=datetime.now(UTC))
            .returning(PROJECT.c.project_id)
        )
        async with self._engine.begin() as connection:
            project_id = (await connection.execute(statement)).scalar()
            if project_id is None:
                raise_logged(logger, ProjectNotFoundError(project.name))
            record = await _read_project_record(connection, project_id)
        logger.info("updated project %r", project.name)
        return record

    async def rename(
        self, old: str, new_name: str, *, description: str | None = None
    ) -> ProjectRecord:
        async with self._engine.begin() as connection:
            project_id = await _lock_project(connection, old)
            validate_renameable(logger, old, new_name, description)
            if old == new_name:
                return await _update_description(connection, project_id, description)
            record = await _move_project(connection, project_id, old, new_name, description)
        logger.info("renamed project %r to %r", old, new_name)
        return record

    async def find_renamed_project(self, name: str, *, as_of: datetime) -> str | None:
        statement = select(PROJECT_ALIAS).where(PROJECT_ALIAS.c.renamed_at > as_of)
        async with self._engine.connect() as connection:
            rows = (await connection.execute(statement)).all()
        aliases = [ProjectAlias.model_validate(row._mapping) for row in rows]
        return find_renamed_project(aliases, name, as_of=as_of)

    async def list_aliases(self) -> list[ProjectAlias]:
        statement = select(PROJECT_ALIAS).order_by(PROJECT_ALIAS.c.renamed_at)
        async with self._engine.connect() as connection:
            rows = (await connection.execute(statement)).all()
        return [ProjectAlias.model_validate(row._mapping) for row in rows]

    async def get(self, name: str) -> ProjectRecord:
        async with self._engine.connect() as connection:
            row = (
                await connection.execute(select_projects().where(PROJECT.c.name == name))
            ).first()
        if row is None:
            raise_logged(logger, ProjectNotFoundError(name))
        return build_project_record(row)

    async def delete(self, name: str, *, cascade: bool = False) -> None:
        async with self._engine.begin() as connection:
            project_id = await _lock_project(connection, name)
            if cascade:
                hide = build_hide_statement().where(NETWORK.c.project_id == project_id)
                await connection.execute(hide)
                # The workflow rows go through the foreign key when the project row goes.
                await connection.execute(
                    delete(WORKFLOW).where(WORKFLOW.c.project_id == project_id)
                )
                # Each workflow's versions go with its row, through ON DELETE CASCADE.
                await connection.execute(
                    delete(WORKFLOW).where(WORKFLOW.c.project_id == project_id)
                )
            await _validate_holds_no_networks(connection, name, project_id)
            await _validate_holds_no_workflows(connection, name, project_id)
            await connection.execute(delete(PROJECT).where(PROJECT.c.project_id == project_id))
        logger.info("deleted project %r", name)

    async def exists(self, name: str) -> bool:
        async with self._engine.connect() as connection:
            found = await find_project_id(connection, name) is not None
        logger.debug("exists check for project %r: %s", name, found)
        return found

    async def list_network_records(self, project: str | ProjectModel) -> list[NetworkRecord]:
        name = get_project_name(project)
        async with self._engine.connect() as connection:
            project_id = await find_project_id(connection, name)
            if project_id is None:
                raise_logged(logger, ProjectNotFoundError(name))
            return await list_network_records(connection, project_id, name)

    async def list(self) -> list[ProjectRecord]:
        statement = select_projects().order_by(PROJECT.c.name.collate(BYTE_ORDER))
        async with self._engine.connect() as connection:
            rows = (await connection.execute(statement)).all()
        return [build_project_record(row) for row in rows]


async def _lock_project(connection: AsyncConnection, name: str) -> int:
    project_id = await lock_project_row(connection, name)
    if project_id is None:
        raise_logged(logger, ProjectNotFoundError(name))
    return project_id


async def _validate_holds_no_networks(
    connection: AsyncConnection, name: str, project_id: int
) -> None:
    statement = select(func.count()).where(NETWORK.c.project_id == project_id)
    count = int((await connection.execute(statement)).scalar_one())
    if count:
        raise_logged(logger, ProjectHasNetworksError(name, count))


async def _read_project_record(connection: AsyncConnection, project_id: int) -> ProjectRecord:
    statement = select_projects().where(PROJECT.c.project_id == project_id)
    return build_project_record((await connection.execute(statement)).one())


async def _update_description(
    connection: AsyncConnection, project_id: int, description: str | None
) -> ProjectRecord:
    current = await _read_project_record(connection, project_id)
    if description is None or description == current.project.description:
        return current
    changed = {"description": description, "updated_at": datetime.now(UTC)}
    await _update_project(connection, project_id, changed)
    logger.info("updated project %r", current.project.name)
    return await _read_project_record(connection, project_id)


async def _move_project(
    connection: AsyncConnection, project_id: int, old: str, new_name: str, description: str | None
) -> ProjectRecord:
    """Call with the project's row locked: ``renamed_at`` is taken after the lock, so a
    network write that locks that row first has finished before it."""
    renamed_at = datetime.now(UTC)
    moved = {"name": new_name, "updated_at": renamed_at}
    if description is not None:
        moved["description"] = description
    await _update_project(connection, project_id, moved)
    await connection.execute(
        insert(PROJECT_ALIAS).values(old_name=old, new_name=new_name, renamed_at=renamed_at)
    )
    return await _read_project_record(connection, project_id)


async def _update_project(
    connection: AsyncConnection, project_id: int, moved: dict[str, object]
) -> None:
    statement = update(PROJECT).where(PROJECT.c.project_id == project_id).values(moved)
    try:
        await connection.execute(statement)
    except IntegrityError as taken:
        if not is_violation(taken, UNIQUE_VIOLATION):
            raise
        raise_logged(logger, ProjectAlreadyExistsError(str(moved["name"])), taken)


async def _validate_holds_no_workflows(
    connection: AsyncConnection, name: str, project_id: int
) -> None:
    held = (
        await connection.execute(
            select(func.count()).select_from(WORKFLOW).where(WORKFLOW.c.project_id == project_id)
        )
    ).scalar_one()
    if held:
        raise_logged(logger, ProjectHasWorkflowsError(name, held))
