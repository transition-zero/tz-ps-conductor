"""The import store's statements, over the ``imports`` table of either database."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime
from typing import Any

from sqlalchemy import Insert, Select, Table, Update, func, select
from tz_ps_models import ImportOutcome, ImportPhase, ImportStatus, NetworkImport

from tz_ps_datawarehouse.adapters.outbound._import_records import serialize_warnings
from tz_ps_datawarehouse.adapters.outbound._job_statements import JobStatements
from tz_ps_datawarehouse.adapters.outbound._located_messages import serialize_problems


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
            network_description=request.network_description,
            status=submitted.status.value,
            created_at=self._serialize_time(submitted.created_at),
        )

    def build_cancelled_to_clean_up_query(self) -> Select[Any]:
        imports = self._imports
        return (
            select(imports)
            .where(
                imports.c.status == ImportStatus.CANCELLED.value,
                imports.c.cleaned_up_at.is_(None),
            )
            .order_by(imports.c.sequence)
        )

    def build_start(self, job_id: str) -> Update:
        # A redelivered start must not move the time the import first started.
        started_at = func.coalesce(self._imports.c.started_at, self.build_now())
        return self.build_advance(
            job_id,
            {
                "status": self.running_status,
                "phase": ImportPhase.READING.value,
                "started_at": started_at,
            },
        )

    def build_saving(self, import_id: str) -> Update:
        imports = self._imports
        return (
            imports.update()
            .where(
                imports.c.import_id == import_id,
                imports.c.status == ImportStatus.RUNNING.value,
            )
            .values(phase=ImportPhase.SAVING.value)
        )

    def build_cancel(self, import_id: str) -> Update:
        return self.build_advance(
            import_id,
            {
                "status": ImportStatus.CANCELLED.value,
                "phase": None,
                "finished_at": self.build_now(),
            },
        )

    def build_cleaned_up(self, import_id: str) -> Update:
        imports = self._imports
        return (
            imports.update()
            .where(
                imports.c.import_id == import_id,
                imports.c.status == ImportStatus.CANCELLED.value,
                imports.c.cleaned_up_at.is_(None),
            )
            .values(cleaned_up_at=self.build_now())
        )

    def build_outcome(self, import_id: str, outcome: ImportOutcome) -> Update:
        failure_reason = outcome.failure_reason
        return self.build_advance(
            import_id,
            {
                "status": outcome.status.value,
                "phase": None,
                "finished_at": self.build_now(),
                "version_id": outcome.version_id,
                "failure_reason": None if failure_reason is None else failure_reason.value,
                "failure_detail": outcome.detail,
                "load_failure_reason": outcome.load_failure_reason,
                "problems": serialize_problems(outcome.problems),
                "warnings": serialize_warnings(outcome.warnings),
                "dropped_warnings": outcome.dropped_warnings,
            },
        )
