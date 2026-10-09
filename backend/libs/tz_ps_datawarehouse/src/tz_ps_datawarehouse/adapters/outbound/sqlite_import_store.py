from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import Row, insert, select
from tz_ps_models import ImportRequest, ImportStatus, NetworkImport

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._sqlite_engine import build_engine, migrate
from tz_ps_datawarehouse.adapters.outbound._sqlite_schema import IMPORTS
from tz_ps_datawarehouse.errors import ImportNotFoundError
from tz_ps_datawarehouse.import_store import ImportStore

logger = logging.getLogger(__name__)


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
            row = connection.execute(
                select(IMPORTS).where(IMPORTS.c.import_id == import_id)
            ).one_or_none()
        if row is None:
            raise_logged(logger, ImportNotFoundError(import_id))
        return _build_import(row)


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
    )
    return NetworkImport(
        import_id=row.import_id,
        request=request,
        status=ImportStatus(row.status),
        created_at=datetime.fromisoformat(row.created_at),
    )
