"""The import store's statements, over the ``imports`` table of either database."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime

from sqlalchemy import Insert, Table, Update
from tz_ps_models import ImportOutcome, ImportStatus, NetworkImport

from tz_ps_datawarehouse.adapters.outbound._import_records import serialize_warnings
from tz_ps_datawarehouse.adapters.outbound._job_statements import JobStatements


class ImportStatements(JobStatements):
    live_statuses = (ImportStatus.QUEUED.value, ImportStatus.RUNNING.value)
    running_status = ImportStatus.RUNNING.value

    def __init__(self, imports: Table, serialize_time: Callable[[datetime], object]) -> None:
        super().__init__(imports, "import_id", serialize_time)
        self._imports = imports

    def build_import_insert(self, submitted: NetworkImport) -> Insert:
        request = submitted.request
        return self._imports.insert().values(
            import_id=submitted.import_id,
            project=request.project,
            network_name=request.name,
            framework=request.framework,
            format=request.format,
            file_name=request.file_name,
            staged_file=request.staged_file,
            title=request.title,
            description=request.description,
            status=submitted.status.value,
            created_at=self._serialize_time(submitted.created_at),
        )

    def build_outcome(self, import_id: str, outcome: ImportOutcome) -> Update:
        failure_reason = outcome.failure_reason
        return self.build_advance(
            import_id,
            {
                "status": outcome.status.value,
                "finished_at": self.build_now(),
                "version_id": outcome.version_id,
                "failure_reason": None if failure_reason is None else failure_reason.value,
                "failure_detail": outcome.detail,
                "load_failure_reason": outcome.load_failure_reason,
                "warnings": serialize_warnings(outcome.warnings),
                "dropped_warnings": outcome.dropped_warnings,
            },
        )
