"""Exports in the warehouse's PostgreSQL database, migrated by the same revisions."""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime

from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine
from tz_ps_models import ExportOutcome, ExportRequest, ExportStatus, NetworkExport, RecordResult

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._export_records import (
    build_export,
    build_refused_outcome_result,
)
from tz_ps_datawarehouse.adapters.outbound._export_statements import ExportStatements
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import (
    LoopBoundEngine,
    build_engine,
    migrate_to_head,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import EXPORTS
from tz_ps_datawarehouse.adapters.outbound.sync_wrappers import SyncExportStore
from tz_ps_datawarehouse.errors import ExportNotFoundError
from tz_ps_datawarehouse.export_store import AsyncExportStore, ExportStore
from tz_ps_datawarehouse.postgresql_limits import PostgresqlLimits

logger = logging.getLogger(__name__)


def _serialize_time(at: datetime) -> datetime:
    return at


_STATEMENTS = ExportStatements(EXPORTS, _serialize_time)


def build_postgresql_export_store(started: LoopBoundEngine) -> ExportStore:
    """Every call runs on the engine's loop thread; whoever started the engine stops it."""
    return SyncExportStore(PostgresqlExportStore(started.engine), started.loop_thread)


def build_async_postgresql_export_store(url: str, limits: PostgresqlLimits) -> AsyncExportStore:
    migrate_to_head(url, limits)
    return PostgresqlExportStore(build_engine(url, limits))


class PostgresqlExportStore(AsyncExportStore):
    def __init__(self, engine: AsyncEngine) -> None:
        self._engine = engine

    async def submit(self, request: ExportRequest) -> NetworkExport:
        submitted = NetworkExport(
            export_id=uuid.uuid4().hex,
            request=request,
            status=ExportStatus.QUEUED,
            created_at=datetime.now(UTC),
        )
        async with self._engine.begin() as connection:
            await connection.execute(_STATEMENTS.build_export_insert(submitted))
        logger.info(
            "queued export %r of network %r of project %r",
            submitted.export_id,
            request.name,
            request.project,
        )
        return submitted

    async def get(self, export_id: str) -> NetworkExport:
        async with self._engine.connect() as connection:
            return await _get_export(connection, export_id)

    async def has_export(self, export_id: str) -> bool:
        async with self._engine.connect() as connection:
            found = await connection.execute(_STATEMENTS.build_query(export_id))
            return found.first() is not None

    async def record_dispatch(self, export_id: str, workflow_id: str) -> RecordResult:
        claim = _STATEMENTS.build_dispatch_claim(export_id, workflow_id)
        async with self._engine.begin() as connection:
            if not (await connection.execute(claim)).rowcount:
                await _get_export(connection, export_id)
                logger.info("export %r is already dispatched", export_id)
                return RecordResult.DUPLICATE
        logger.info("export %r dispatched as workflow %r", export_id, workflow_id)
        return RecordResult.APPLIED

    async def record_redispatch(
        self, export_id: str, held_by: str, workflow_id: str
    ) -> RecordResult:
        move = _STATEMENTS.build_redispatch(export_id, held_by, workflow_id)
        async with self._engine.begin() as connection:
            if not (await connection.execute(move)).rowcount:
                await _get_export(connection, export_id)
                logger.info("export %r is not held by workflow %r", export_id, held_by)
                return RecordResult.DUPLICATE
        logger.info(
            "export %r dispatched again as workflow %r, in place of %r",
            export_id,
            workflow_id,
            held_by,
        )
        return RecordResult.APPLIED

    async def list_pending_dispatches(self) -> list[NetworkExport]:
        async with self._engine.connect() as connection:
            rows = await connection.execute(_STATEMENTS.build_pending_query())
            pending = [build_export(row) for row in rows]
        logger.debug("listed pending export dispatches: %d found", len(pending))
        return pending

    async def mark_running(self, export_id: str) -> ExportStatus:
        async with self._engine.begin() as connection:
            if not (await connection.execute(_STATEMENTS.build_start(export_id))).rowcount:
                return (await _get_export(connection, export_id)).status
        logger.info("export %r is running", export_id)
        return ExportStatus.RUNNING

    async def mark_cancelled(self, export_id: str) -> ExportStatus:
        async with self._engine.begin() as connection:
            if not (await connection.execute(_STATEMENTS.build_cancel(export_id))).rowcount:
                return (await _get_export(connection, export_id)).status
        logger.info("export %r is cancelled", export_id)
        return ExportStatus.CANCELLED

    async def record_outcome(self, export_id: str, outcome: ExportOutcome) -> RecordResult:
        advance = _STATEMENTS.build_outcome(export_id, outcome)
        async with self._engine.begin() as connection:
            if not (await connection.execute(advance)).rowcount:
                recorded = await _get_export(connection, export_id)
                return build_refused_outcome_result(recorded, outcome)
        logger.info("export %r finished %s", export_id, outcome.status.value)
        return RecordResult.APPLIED


async def _get_export(connection: AsyncConnection, export_id: str) -> NetworkExport:
    row = (await connection.execute(_STATEMENTS.build_query(export_id))).one_or_none()
    if row is None:
        raise_logged(logger, ExportNotFoundError(export_id))
    return build_export(row)
