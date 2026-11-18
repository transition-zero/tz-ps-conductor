from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime

from sqlalchemy import Connection
from tz_ps_models import ExportOutcome, ExportRequest, ExportStatus, NetworkExport, RecordResult

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._export_records import (
    build_export,
    build_refused_outcome_result,
)
from tz_ps_datawarehouse.adapters.outbound._export_statements import ExportStatements
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_engine, migrate
from tz_ps_datawarehouse.adapters.outbound.sqlite._schema import EXPORTS
from tz_ps_datawarehouse.errors import ExportNotFoundError
from tz_ps_datawarehouse.export_store import ExportStore

logger = logging.getLogger(__name__)

_STATEMENTS = ExportStatements(EXPORTS, datetime.isoformat)


class SqliteExportStore(ExportStore):
    def __init__(self, url: str) -> None:
        self._engine = build_engine(url)
        migrate(self._engine)

    def submit(self, request: ExportRequest) -> NetworkExport:
        submitted = NetworkExport(
            export_id=uuid.uuid4().hex,
            request=request,
            status=ExportStatus.QUEUED,
            created_at=datetime.now(UTC),
        )
        with self._engine.begin() as connection:
            connection.execute(_STATEMENTS.build_export_insert(submitted))
        logger.info(
            "queued export %r of network %r of project %r",
            submitted.export_id,
            request.name,
            request.project,
        )
        return submitted

    def get(self, export_id: str) -> NetworkExport:
        with self._engine.connect() as connection:
            return _get_export(connection, export_id)

    def has_export(self, export_id: str) -> bool:
        with self._engine.connect() as connection:
            return connection.execute(_STATEMENTS.build_query(export_id)).first() is not None

    def record_dispatch(self, export_id: str, workflow_id: str) -> RecordResult:
        with self._engine.begin() as connection:
            claim = _STATEMENTS.build_dispatch_claim(export_id, workflow_id)
            if not connection.execute(claim).rowcount:
                _get_export(connection, export_id)
                logger.info("export %r is already dispatched", export_id)
                return RecordResult.DUPLICATE
        logger.info("export %r dispatched as workflow %r", export_id, workflow_id)
        return RecordResult.APPLIED

    def record_redispatch(self, export_id: str, held_by: str, workflow_id: str) -> RecordResult:
        with self._engine.begin() as connection:
            move = _STATEMENTS.build_redispatch(export_id, held_by, workflow_id)
            if not connection.execute(move).rowcount:
                _get_export(connection, export_id)
                logger.info("export %r is not held by workflow %r", export_id, held_by)
                return RecordResult.DUPLICATE
        logger.info(
            "export %r dispatched again as workflow %r, in place of %r",
            export_id,
            workflow_id,
            held_by,
        )
        return RecordResult.APPLIED

    def list_pending_dispatches(self) -> list[NetworkExport]:
        with self._engine.connect() as connection:
            rows = connection.execute(_STATEMENTS.build_pending_query())
            pending = [build_export(row) for row in rows]
        logger.debug("listed pending export dispatches: %d found", len(pending))
        return pending

    def mark_running(self, export_id: str) -> ExportStatus:
        with self._engine.begin() as connection:
            if not connection.execute(_STATEMENTS.build_start(export_id)).rowcount:
                return _get_export(connection, export_id).status
        logger.info("export %r is running", export_id)
        return ExportStatus.RUNNING

    def mark_cancelled(self, export_id: str) -> ExportStatus:
        with self._engine.begin() as connection:
            if not connection.execute(_STATEMENTS.build_cancel(export_id)).rowcount:
                return _get_export(connection, export_id).status
        logger.info("export %r is cancelled", export_id)
        return ExportStatus.CANCELLED

    def record_outcome(self, export_id: str, outcome: ExportOutcome) -> RecordResult:
        with self._engine.begin() as connection:
            if not connection.execute(_STATEMENTS.build_outcome(export_id, outcome)).rowcount:
                return build_refused_outcome_result(_get_export(connection, export_id), outcome)
        logger.info("export %r finished %s", export_id, outcome.status.value)
        return RecordResult.APPLIED


def _get_export(connection: Connection, export_id: str) -> NetworkExport:
    row = connection.execute(_STATEMENTS.build_query(export_id)).one_or_none()
    if row is None:
        raise_logged(logger, ExportNotFoundError(export_id))
    return build_export(row)
