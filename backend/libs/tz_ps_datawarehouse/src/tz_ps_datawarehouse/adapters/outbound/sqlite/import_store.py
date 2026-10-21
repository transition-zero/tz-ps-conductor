from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime
from typing import Any

from pydantic import TypeAdapter
from sqlalchemy import Connection, Row, func, insert, select
from tz_ps_models import (
    ImportFailureReason,
    ImportOutcome,
    ImportRequest,
    ImportStatus,
    NetworkFileWarning,
    NetworkImport,
    RecordResult,
    VersionId,
)

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_engine, migrate
from tz_ps_datawarehouse.adapters.outbound.sqlite._schema import IMPORTS
from tz_ps_datawarehouse.errors import ImportNotFoundError
from tz_ps_datawarehouse.import_store import ImportStore

logger = logging.getLogger(__name__)

_LIVE_STATUSES = (ImportStatus.QUEUED.value, ImportStatus.RUNNING.value)
_WARNINGS = TypeAdapter(tuple[NetworkFileWarning, ...])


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
            connection.execute(insert(IMPORTS).values(**_build_row(submitted)))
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
            claimed = connection.execute(
                IMPORTS.update()
                .where(IMPORTS.c.import_id == import_id, IMPORTS.c.workflow_id.is_(None))
                .values(workflow_id=workflow_id)
            ).rowcount
            if not claimed:
                _get_import(connection, import_id)
                logger.info("import %r is already dispatched", import_id)
                return RecordResult.DUPLICATE
        logger.info("import %r dispatched as workflow %r", import_id, workflow_id)
        return RecordResult.APPLIED

    def record_redispatch(self, import_id: str, held_by: str, workflow_id: str) -> RecordResult:
        with self._engine.begin() as connection:
            moved = connection.execute(
                IMPORTS.update()
                .where(
                    IMPORTS.c.import_id == import_id,
                    IMPORTS.c.workflow_id == held_by,
                    IMPORTS.c.status.in_(_LIVE_STATUSES),
                )
                .values(workflow_id=workflow_id)
            ).rowcount
            if not moved:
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
            rows = connection.execute(
                select(IMPORTS)
                .where(IMPORTS.c.status.in_(_LIVE_STATUSES))
                .order_by(IMPORTS.c.sequence)
            )
            pending = [_build_import(row) for row in rows]
        logger.debug("listed pending import dispatches: %d found", len(pending))
        return pending

    def mark_running(self, import_id: str) -> ImportStatus:
        with self._engine.begin() as connection:
            # A redelivered start must not move the time the import first started.
            started = func.coalesce(IMPORTS.c.started_at, _build_now_timestamp())
            running = {"status": ImportStatus.RUNNING.value, "started_at": started}
            if not _advance(connection, import_id, running):
                return _get_import(connection, import_id).status
        logger.info("import %r is running", import_id)
        return ImportStatus.RUNNING

    def record_outcome(self, import_id: str, outcome: ImportOutcome) -> RecordResult:
        values = {
            "status": outcome.status.value,
            "finished_at": _build_now_timestamp(),
            "version_id": outcome.version_id,
            "failure_reason": outcome.failure_reason.value if outcome.failure_reason else None,
            "failure_detail": outcome.detail,
            "load_failure_reason": outcome.load_failure_reason,
            "warnings": _WARNINGS.dump_json(outcome.warnings).decode(),
        }
        with self._engine.begin() as connection:
            if not _advance(connection, import_id, values):
                return _report_refused_outcome(_get_import(connection, import_id), outcome)
        logger.info("import %r finished %s", import_id, outcome.status.value)
        return RecordResult.APPLIED


def _advance(connection: Connection, import_id: str, values: dict[str, Any]) -> bool:
    return bool(
        connection.execute(
            IMPORTS.update()
            .where(IMPORTS.c.import_id == import_id, IMPORTS.c.status.in_(_LIVE_STATUSES))
            .values(**values)
        ).rowcount
    )


def _get_import(connection: Connection, import_id: str) -> NetworkImport:
    row = connection.execute(select(IMPORTS).where(IMPORTS.c.import_id == import_id)).one_or_none()
    if row is None:
        raise_logged(logger, ImportNotFoundError(import_id))
    return _build_import(row)


def _report_refused_outcome(recorded: NetworkImport, outcome: ImportOutcome) -> RecordResult:
    if outcome.status is recorded.status:
        return RecordResult.DUPLICATE
    logger.error(
        "conflicting outcome for import %r: recorded %s, refused %s",
        recorded.import_id,
        recorded.status.value,
        outcome.status.value,
    )
    return RecordResult.CONFLICT


def _build_now_timestamp() -> str:
    return datetime.now(UTC).isoformat()


def _build_row(submitted: NetworkImport) -> dict[str, object]:
    request = submitted.request
    return {
        "import_id": submitted.import_id,
        "project": request.project,
        "network_name": request.name,
        "framework": request.framework,
        "file_name": request.file_name,
        "staged_file": request.staged_file,
        "title": request.title,
        "description": request.description,
        "staged_series_file": request.staged_series_file,
        "series_file_name": request.series_file_name,
        "status": submitted.status.value,
        "created_at": submitted.created_at.isoformat(),
    }


def _build_import(row: Row[Any]) -> NetworkImport:
    request = ImportRequest(
        project=row.project,
        name=row.network_name,
        framework=row.framework,
        file_name=row.file_name,
        staged_file=row.staged_file,
        title=row.title,
        description=row.description,
        staged_series_file=row.staged_series_file,
        series_file_name=row.series_file_name,
    )
    status = ImportStatus(row.status)
    return NetworkImport(
        import_id=row.import_id,
        request=request,
        status=status,
        created_at=datetime.fromisoformat(row.created_at),
        workflow_id=row.workflow_id,
        started_at=_parse_timestamp(row.started_at),
        finished_at=_parse_timestamp(row.finished_at),
        outcome=_build_outcome(row, status),
    )


def _build_outcome(row: Row[Any], status: ImportStatus) -> ImportOutcome | None:
    warnings = _WARNINGS.validate_json(row.warnings) if row.warnings else ()
    if status is ImportStatus.SUCCEEDED:
        return ImportOutcome.build_success(VersionId(row.version_id), warnings=warnings)
    if status is ImportStatus.FAILED:
        return ImportOutcome.build_failure(
            ImportFailureReason(row.failure_reason),
            row.failure_detail or "",
            load_failure_reason=row.load_failure_reason,
            warnings=warnings,
        )
    return None


def _parse_timestamp(value: str | None) -> datetime | None:
    return datetime.fromisoformat(value) if value is not None else None
