"""The export store's statements, over the ``exports`` table of either database."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime

from sqlalchemy import Insert, Table, Update
from tz_ps_models import ExportOutcome, ExportStatus, NetworkExport

from tz_ps_datawarehouse.adapters.outbound._job_statements import JobStatements
from tz_ps_datawarehouse.adapters.outbound._located_messages import serialize_problems


class ExportStatements(JobStatements):
    live_statuses = (ExportStatus.QUEUED.value, ExportStatus.RUNNING.value)
    running_status = ExportStatus.RUNNING.value

    def __init__(self, exports: Table, serialize_time: Callable[[datetime], object]) -> None:
        super().__init__(exports, "export_id", serialize_time)
        self._exports = exports

    def build_export_insert(self, submitted: NetworkExport) -> Insert:
        request = submitted.request
        return self._exports.insert().values(
            export_id=submitted.export_id,
            project=request.project,
            network_name=request.name,
            version_id=request.version_id,
            framework=request.framework,
            format=request.format,
            file_name=request.file_name,
            status=submitted.status.value,
            created_at=self._serialize_time(submitted.created_at),
        )

    def build_cancel(self, export_id: str) -> Update:
        return self.build_advance(
            export_id,
            {"status": ExportStatus.CANCELLED.value, "finished_at": self.build_now()},
        )

    def build_outcome(self, export_id: str, outcome: ExportOutcome) -> Update:
        failure_reason = outcome.failure_reason
        return self.build_advance(
            export_id,
            {
                "status": outcome.status.value,
                "finished_at": self.build_now(),
                "file_key": outcome.file_key,
                "failure_reason": None if failure_reason is None else failure_reason.value,
                "failure_detail": outcome.detail,
                "problems": serialize_problems(outcome.problems),
            },
        )
