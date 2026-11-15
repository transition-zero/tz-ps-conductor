"""Imports in the warehouse's PostgreSQL database, migrated by the same revisions."""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime

from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine
from tz_ps_models import ImportOutcome, ImportRequest, ImportStatus, NetworkImport, RecordResult

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._import_records import (
    build_import,
    report_refused_outcome,
)
from tz_ps_datawarehouse.adapters.outbound._import_statements import ImportStatements
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import (
    LoopBoundEngine,
    build_engine,
    migrate_to_head,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import IMPORTS
from tz_ps_datawarehouse.adapters.outbound.sync_wrappers import SyncImportStore
from tz_ps_datawarehouse.errors import ImportNotFoundError
from tz_ps_datawarehouse.import_store import AsyncImportStore, ImportStore
from tz_ps_datawarehouse.postgresql_limits import PostgresqlLimits

logger = logging.getLogger(__name__)


def _serialize_time(at: datetime) -> datetime:
    return at


_STATEMENTS = ImportStatements(IMPORTS, _serialize_time)


def build_postgresql_import_store(started: LoopBoundEngine) -> ImportStore:
    """Every call runs on the engine's loop thread; whoever started the engine stops it."""
    return SyncImportStore(PostgresqlImportStore(started.engine), started.loop_thread)


def build_async_postgresql_import_store(url: str, limits: PostgresqlLimits) -> AsyncImportStore:
    migrate_to_head(url, limits)
    return PostgresqlImportStore(build_engine(url, limits))


class PostgresqlImportStore(AsyncImportStore):
    def __init__(self, engine: AsyncEngine) -> None:
        self._engine = engine

    async def submit(self, request: ImportRequest) -> NetworkImport:
        submitted = NetworkImport(
            import_id=uuid.uuid4().hex,
            request=request,
            status=ImportStatus.QUEUED,
            created_at=datetime.now(UTC),
        )
        async with self._engine.begin() as connection:
            await connection.execute(_STATEMENTS.build_import_insert(submitted))
        logger.info(
            "queued import %r of network %r into project %r",
            submitted.import_id,
            request.name,
            request.project,
        )
        return submitted

    async def get(self, import_id: str) -> NetworkImport:
        async with self._engine.connect() as connection:
            return await _get_import(connection, import_id)

    async def record_dispatch(self, import_id: str, workflow_id: str) -> RecordResult:
        claim = _STATEMENTS.build_dispatch_claim(import_id, workflow_id)
        async with self._engine.begin() as connection:
            if not (await connection.execute(claim)).rowcount:
                await _get_import(connection, import_id)
                logger.info("import %r is already dispatched", import_id)
                return RecordResult.DUPLICATE
        logger.info("import %r dispatched as workflow %r", import_id, workflow_id)
        return RecordResult.APPLIED

    async def record_redispatch(
        self, import_id: str, held_by: str, workflow_id: str
    ) -> RecordResult:
        move = _STATEMENTS.build_redispatch(import_id, held_by, workflow_id)
        async with self._engine.begin() as connection:
            if not (await connection.execute(move)).rowcount:
                await _get_import(connection, import_id)
                logger.info("import %r is not held by workflow %r", import_id, held_by)
                return RecordResult.DUPLICATE
        logger.info(
            "import %r dispatched again as workflow %r, in place of %r",
            import_id,
            workflow_id,
            held_by,
        )
        return RecordResult.APPLIED

    async def list_pending_dispatches(self) -> list[NetworkImport]:
        async with self._engine.connect() as connection:
            rows = await connection.execute(_STATEMENTS.build_pending_query())
            pending = [build_import(row) for row in rows]
        logger.debug("listed pending import dispatches: %d found", len(pending))
        return pending

    async def list_cancelled_to_clean_up(self) -> list[NetworkImport]:
        async with self._engine.connect() as connection:
            rows = await connection.execute(_STATEMENTS.build_cancelled_to_clean_up_query())
            cancelled = [build_import(row) for row in rows]
        logger.debug("listed cancelled imports to clean up: %d found", len(cancelled))
        return cancelled

    async def mark_running(self, import_id: str) -> ImportStatus:
        async with self._engine.begin() as connection:
            if not (await connection.execute(_STATEMENTS.build_start(import_id))).rowcount:
                return (await _get_import(connection, import_id)).status
        logger.info("import %r is running", import_id)
        return ImportStatus.RUNNING

    async def mark_saving(self, import_id: str) -> ImportStatus:
        async with self._engine.begin() as connection:
            if not (await connection.execute(_STATEMENTS.build_saving(import_id))).rowcount:
                return (await _get_import(connection, import_id)).status
        logger.info("import %r is saving its network", import_id)
        return ImportStatus.RUNNING

    async def mark_cancelled(self, import_id: str) -> ImportStatus:
        async with self._engine.begin() as connection:
            if not (await connection.execute(_STATEMENTS.build_cancel(import_id))).rowcount:
                return (await _get_import(connection, import_id)).status
        logger.info("import %r is cancelled", import_id)
        return ImportStatus.CANCELLED

    async def mark_cleaned_up(self, import_id: str) -> None:
        async with self._engine.begin() as connection:
            if not (await connection.execute(_STATEMENTS.build_cleaned_up(import_id))).rowcount:
                await _get_import(connection, import_id)
                return
        logger.info("cancelled import %r is cleaned up", import_id)

    async def record_outcome(self, import_id: str, outcome: ImportOutcome) -> RecordResult:
        advance = _STATEMENTS.build_outcome(import_id, outcome)
        async with self._engine.begin() as connection:
            if not (await connection.execute(advance)).rowcount:
                recorded = await _get_import(connection, import_id)
                return report_refused_outcome(recorded, outcome)
        logger.info("import %r finished %s", import_id, outcome.status.value)
        return RecordResult.APPLIED


async def _get_import(connection: AsyncConnection, import_id: str) -> NetworkImport:
    row = (await connection.execute(_STATEMENTS.build_import_query(import_id))).one_or_none()
    if row is None:
        raise_logged(logger, ImportNotFoundError(import_id))
    return build_import(row)
