"""The models an export store builds from its rows, whichever database holds them."""

from __future__ import annotations

import logging
from typing import Any

from sqlalchemy import Row
from tz_ps_models import (
    ExportFailureReason,
    ExportOutcome,
    ExportRequest,
    ExportStatus,
    NetworkExport,
    ObjectKey,
    RecordResult,
    VersionId,
)

from tz_ps_datawarehouse.adapters.outbound._located_messages import parse_problems
from tz_ps_datawarehouse.adapters.outbound._run_records import parse_time, parse_timestamp

logger = logging.getLogger(__name__)


def build_export(row: Row[Any]) -> NetworkExport:
    status = ExportStatus(row.status)
    return NetworkExport(
        export_id=row.export_id,
        request=_build_request(row),
        status=status,
        created_at=parse_time(row.created_at),
        workflow_id=row.workflow_id,
        started_at=parse_timestamp(row.started_at),
        finished_at=parse_timestamp(row.finished_at),
        outcome=_build_outcome(row, status),
    )


def build_refused_outcome_result(recorded: NetworkExport, outcome: ExportOutcome) -> RecordResult:
    if outcome.status is recorded.status:
        return RecordResult.DUPLICATE
    if recorded.status is ExportStatus.CANCELLED:
        logger.info(
            "export %r was cancelled; its %s outcome is dropped",
            recorded.export_id,
            outcome.status.value,
        )
        return RecordResult.CANCELLED
    logger.error(
        "conflicting outcome for export %r: recorded %s, refused %s",
        recorded.export_id,
        recorded.status.value,
        outcome.status.value,
    )
    return RecordResult.CONFLICT


def _build_request(row: Row[Any]) -> ExportRequest:
    return ExportRequest(
        project=row.project,
        name=row.network_name,
        version_id=VersionId(row.version_id),
        framework=row.framework,
        format=row.format,
        file_name=row.file_name,
    )


def _build_outcome(row: Row[Any], status: ExportStatus) -> ExportOutcome | None:
    if status is ExportStatus.SUCCEEDED:
        return ExportOutcome.build_success(ObjectKey(row.file_key))
    if status is ExportStatus.FAILED:
        return ExportOutcome.build_failure(
            ExportFailureReason(row.failure_reason),
            row.failure_detail or "",
            problems=parse_problems(row.problems),
        )
    return None
