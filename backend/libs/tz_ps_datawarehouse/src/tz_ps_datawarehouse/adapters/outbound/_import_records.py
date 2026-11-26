"""The models an import store builds from its rows, whichever database holds them."""

from __future__ import annotations

import logging
from collections.abc import Sequence
from typing import Any

from pydantic import TypeAdapter
from sqlalchemy import Row
from tz_ps_models import (
    ImportFailureReason,
    ImportOutcome,
    ImportPhase,
    ImportRequest,
    ImportStatus,
    LocatedMessage,
    NetworkFileWarning,
    NetworkImport,
    RecordResult,
    VersionId,
)

from tz_ps_datawarehouse.adapters.outbound._run_records import parse_time, parse_timestamp

logger = logging.getLogger(__name__)

_WARNINGS = TypeAdapter(tuple[NetworkFileWarning, ...])
_PROBLEMS = TypeAdapter(tuple[LocatedMessage, ...])


def serialize_warnings(warnings: Sequence[NetworkFileWarning]) -> str:
    return _WARNINGS.dump_json(tuple(warnings)).decode()


def serialize_problems(problems: Sequence[LocatedMessage]) -> str:
    return _PROBLEMS.dump_json(tuple(problems)).decode()


def build_import(row: Row[Any]) -> NetworkImport:
    status = ImportStatus(row.status)
    return NetworkImport(
        import_id=row.import_id,
        request=_build_request(row),
        status=status,
        created_at=parse_time(row.created_at),
        phase=None if row.phase is None else ImportPhase(row.phase),
        workflow_id=row.workflow_id,
        started_at=parse_timestamp(row.started_at),
        finished_at=parse_timestamp(row.finished_at),
        outcome=_build_outcome(row, status),
    )


def report_refused_outcome(recorded: NetworkImport, outcome: ImportOutcome) -> RecordResult:
    if outcome.status is recorded.status:
        return RecordResult.DUPLICATE
    if recorded.status is ImportStatus.CANCELLED:
        logger.info(
            "import %r was cancelled; its %s outcome is dropped",
            recorded.import_id,
            outcome.status.value,
        )
        return RecordResult.CANCELLED
    logger.error(
        "conflicting outcome for import %r: recorded %s, refused %s",
        recorded.import_id,
        recorded.status.value,
        outcome.status.value,
    )
    return RecordResult.CONFLICT


def _build_request(row: Row[Any]) -> ImportRequest:
    return ImportRequest(
        project=row.project,
        name=row.network_name,
        framework=row.framework,
        format=row.format,
        file_name=row.file_name,
        staged_file=row.staged_file,
        title=row.title,
        description=row.description,
        network_description=row.network_description,
    )


def _build_outcome(row: Row[Any], status: ImportStatus) -> ImportOutcome | None:
    warnings = _WARNINGS.validate_json(row.warnings) if row.warnings else ()
    if status is ImportStatus.SUCCEEDED:
        return ImportOutcome.build_success(
            VersionId(row.version_id), warnings=warnings, dropped_warnings=row.dropped_warnings
        )
    if status is ImportStatus.FAILED:
        return ImportOutcome.build_failure(
            ImportFailureReason(row.failure_reason),
            row.failure_detail or "",
            load_failure_reason=row.load_failure_reason,
            problems=_PROBLEMS.validate_json(row.problems) if row.problems else (),
            warnings=warnings,
            dropped_warnings=row.dropped_warnings,
        )
    return None
