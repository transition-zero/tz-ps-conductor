from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime

from sqlalchemy import Connection
from tz_ps_models import ImportOutcome, ImportRequest, ImportStatus, NetworkImport, RecordResult

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._import_records import (
    build_import,
    report_refused_outcome,
)
from tz_ps_datawarehouse.adapters.outbound._import_statements import ImportStatements
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_engine, migrate
from tz_ps_datawarehouse.adapters.outbound.sqlite._schema import IMPORTS
from tz_ps_datawarehouse.errors import ImportNotFoundError
from tz_ps_datawarehouse.import_store import ImportStore

logger = logging.getLogger(__name__)

_STATEMENTS = ImportStatements(IMPORTS, datetime.isoformat)


class SqliteImportStore(ImportStore):
    def __init__(self, url: str) -> None:
        self._engine = build_engine(url)
        migrate(self._engine)

    def submit(self, request: ImportRequest) -> NetworkImport:
        submitted = NetworkImport(
            import_id=uuid.uuid4().hex,
            request=request,
            status=ImportStatus.QUEUED,
            created_at=datetime.now(UTC),
        )
        with self._engine.begin() as connection:
            connection.execute(_STATEMENTS.build_import_insert(submitted))
        logger.info(
            "queued import %r of network %r into project %r",
            submitted.import_id,
            request.name,
            request.project,
        )
        return submitted

    def get(self, import_id: str) -> NetworkImport:
        with self._engine.connect() as connection:
            return _get_import(connection, import_id)

    def record_dispatch(self, import_id: str, workflow_id: str) -> RecordResult:
        with self._engine.begin() as connection:
            claim = _STATEMENTS.build_dispatch_claim(import_id, workflow_id)
            if not connection.execute(claim).rowcount:
                _get_import(connection, import_id)
                logger.info("import %r is already dispatched", import_id)
                return RecordResult.DUPLICATE
        logger.info("import %r dispatched as workflow %r", import_id, workflow_id)
        return RecordResult.APPLIED

    def record_redispatch(self, import_id: str, held_by: str, workflow_id: str) -> RecordResult:
        with self._engine.begin() as connection:
            move = _STATEMENTS.build_redispatch(import_id, held_by, workflow_id)
            if not connection.execute(move).rowcount:
                _get_import(connection, import_id)
                logger.info("import %r is not held by workflow %r", import_id, held_by)
                return RecordResult.DUPLICATE
        logger.info(
            "import %r dispatched again as workflow %r, in place of %r",
            import_id,
            workflow_id,
            held_by,
        )
        return RecordResult.APPLIED

    def list_pending_dispatches(self) -> list[NetworkImport]:
        with self._engine.connect() as connection:
            rows = connection.execute(_STATEMENTS.build_pending_query())
            pending = [build_import(row) for row in rows]
        logger.debug("listed pending import dispatches: %d found", len(pending))
        return pending

    def list_cancelled_to_clean_up(self) -> list[NetworkImport]:
        with self._engine.connect() as connection:
            rows = connection.execute(_STATEMENTS.build_cancelled_to_clean_up_query())
            cancelled = [build_import(row) for row in rows]
        logger.debug("listed cancelled imports to clean up: %d found", len(cancelled))
        return cancelled

    def mark_running(self, import_id: str) -> ImportStatus:
        with self._engine.begin() as connection:
            if not connection.execute(_STATEMENTS.build_start(import_id)).rowcount:
                return _get_import(connection, import_id).status
        logger.info("import %r is running", import_id)
        return ImportStatus.RUNNING

    def mark_saving(self, import_id: str) -> ImportStatus:
        with self._engine.begin() as connection:
            if not connection.execute(_STATEMENTS.build_saving(import_id)).rowcount:
                return _get_import(connection, import_id).status
        logger.info("import %r is saving its network", import_id)
        return ImportStatus.RUNNING

    def mark_cancelled(self, import_id: str) -> ImportStatus:
        with self._engine.begin() as connection:
            if not connection.execute(_STATEMENTS.build_cancel(import_id)).rowcount:
                return _get_import(connection, import_id).status
        logger.info("import %r is cancelled", import_id)
        return ImportStatus.CANCELLED

    def mark_cleaned_up(self, import_id: str) -> None:
        with self._engine.begin() as connection:
            if not connection.execute(_STATEMENTS.build_cleaned_up(import_id)).rowcount:
                _get_import(connection, import_id)
                return
        logger.info("cancelled import %r is cleaned up", import_id)

    def record_outcome(self, import_id: str, outcome: ImportOutcome) -> RecordResult:
        with self._engine.begin() as connection:
            if not connection.execute(_STATEMENTS.build_outcome(import_id, outcome)).rowcount:
                return report_refused_outcome(_get_import(connection, import_id), outcome)
        logger.info("import %r finished %s", import_id, outcome.status.value)
        return RecordResult.APPLIED


def _get_import(connection: Connection, import_id: str) -> NetworkImport:
    row = connection.execute(_STATEMENTS.build_import_query(import_id)).one_or_none()
    if row is None:
        raise_logged(logger, ImportNotFoundError(import_id))
    return build_import(row)
