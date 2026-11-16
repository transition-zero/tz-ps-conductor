"""The workflow run store's models, built from a row of either database."""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any, Final

from pydantic import JsonValue, TypeAdapter, ValidationError
from sqlalchemy import Row
from tz_ps_models import (
    RecordResult,
    RequiredStep,
    StepRecord,
    WorkflowReportRecord,
    WorkflowRunRecord,
    WorkflowRunRequest,
    WorkflowRunStatus,
)

from tz_ps_datawarehouse.adapters.outbound._run_records import parse_time, parse_timestamp

logger = logging.getLogger(__name__)

_VALUES: Final = TypeAdapter(dict[str, JsonValue])

_STEPS: Final = TypeAdapter(tuple[RequiredStep, ...])

_SOLVE_PARAMS: Final = TypeAdapter(dict[str, dict[str, JsonValue]])

_STEP_FIELDS: Final = frozenset(StepRecord.model_fields)

_ITEM: Final = TypeAdapter(JsonValue)


def serialize_values(values: Mapping[str, JsonValue]) -> str:
    return _VALUES.dump_json(dict(values)).decode()


def serialize_steps(steps: tuple[RequiredStep, ...]) -> str:
    return _STEPS.dump_json(steps).decode()


def serialize_item(item: JsonValue) -> str | None:
    return None if item is None else _ITEM.dump_json(item).decode()


def serialize_solve_params(solve_params: Mapping[str, Mapping[str, JsonValue]]) -> str:
    plain = {framework: dict(params) for framework, params in solve_params.items()}
    return _SOLVE_PARAMS.dump_json(plain).decode()


def build_workflow_run(row: Row[Any]) -> WorkflowRunRecord:
    request = WorkflowRunRequest(
        project=row.project,
        workflow_name=row.workflow_name,
        code_hash=row.code_hash,
        values=_VALUES.validate_json(row.values_json),
        steps=_STEPS.validate_json(row.steps_json),
        solve_params=_SOLVE_PARAMS.validate_json(row.solve_params_json),
        up_to_step_key=row.up_to_step_key,
        from_run_id=row.from_run_id,
        from_step_key=row.from_step_key,
    )
    return WorkflowRunRecord(
        run_id=row.run_id,
        request=request,
        status=WorkflowRunStatus(row.status),
        created_at=parse_time(row.created_at),
        started_at=parse_timestamp(row.started_at),
        finished_at=parse_timestamp(row.finished_at),
        note=row.note,
        executor_id=row.executor_id,
        is_cancel_requested=row.is_cancel_requested,
    )


def parse_workflow_run_or_none(row: Row[Any]) -> WorkflowRunRecord | None:
    try:
        return build_workflow_run(row)
    except ValueError as unreadable:
        logger.error("workflow run %r is unreadable: %s", row.run_id, unreadable)
        return None


def parse_step_or_none(row: Row[Any]) -> StepRecord | None:
    """A step that a newer vocabulary wrote is logged and left out, so it does not fail
    the listing."""
    fields = {field: value for field, value in row._mapping.items() if field in _STEP_FIELDS}
    try:
        return StepRecord.model_validate({**fields, "item": _parse_item(row.item)})
    except ValidationError:
        logger.error("workflow run %r has an unreadable step: %s", row.run_id, fields)
        return None


def _parse_item(text: str | None) -> JsonValue:
    return None if text is None else _ITEM.validate_json(text)


def log_refused_end(
    recorded: WorkflowRunRecord, held_by: str | None, status: WorkflowRunStatus
) -> RecordResult:
    if not recorded.status.is_terminal:
        logger.warning(
            "refused end %s for workflow run %r from %s: %s runs it now",
            status.value,
            recorded.run_id,
            held_by,
            recorded.executor_id,
        )
        return RecordResult.CONFLICT
    if status is recorded.status:
        return RecordResult.DUPLICATE
    logger.error(
        "conflicting end for workflow run %r: recorded %s, refused %s",
        recorded.run_id,
        recorded.status.value,
        status.value,
    )
    return RecordResult.CONFLICT


def build_workflow_report(row: Row[Any]) -> WorkflowReportRecord:
    return WorkflowReportRecord(
        run_id=row.run_id,
        step_key=row.step_key,
        report_json=row.report_json,
        recorded_at=parse_time(row.recorded_at),
    )
