"""The workflow run store's models, built from a row of either database."""

from __future__ import annotations

import json
import logging
from collections.abc import Mapping
from typing import Any, Final

from pydantic import JsonValue, TypeAdapter, ValidationError
from sqlalchemy import Row
from tz_ps_models import (
    NetworkRef,
    RecordResult,
    RequiredStep,
    SavedStepOutput,
    StepRecord,
    WorkflowKey,
    WorkflowRunRecord,
    WorkflowRunRequest,
    WorkflowRunStatus,
    validate_storable_text,
)

from tz_ps_datawarehouse.adapters.outbound._run_records import parse_time, parse_timestamp
from tz_ps_datawarehouse.errors import (
    EmptyIdempotencyKeyError,
    IdempotencyConflictError,
    IdempotencyKeyTooLongError,
    WorkflowRunAlreadyExistsError,
    WorkflowRunInProgressError,
)

logger = logging.getLogger(__name__)

_VALUES: Final = TypeAdapter(dict[str, JsonValue])

_STEPS: Final = TypeAdapter(tuple[RequiredStep, ...])

_SOLVE_PARAMS: Final = TypeAdapter(dict[str, dict[str, JsonValue]])

_STEP_FIELDS: Final = frozenset(StepRecord.model_fields)

_ITEM: Final = TypeAdapter(JsonValue)

_GIVEN_VARIABLE_NAMES: Final = TypeAdapter(tuple[str, ...])


def serialize_values(values: Mapping[str, JsonValue]) -> str:
    return _VALUES.dump_json(dict(values)).decode()


def serialize_steps(steps: tuple[RequiredStep, ...]) -> str:
    return _STEPS.dump_json(steps).decode()


def serialize_item(item: JsonValue) -> str | None:
    return None if item is None else _ITEM.dump_json(item).decode()


def serialize_given_variable_names(names: tuple[str, ...] | None) -> str | None:
    return None if names is None else _GIVEN_VARIABLE_NAMES.dump_json(names).decode()


def serialize_solve_params(solve_params: Mapping[str, Mapping[str, JsonValue]]) -> str:
    plain = {framework: dict(params) for framework, params in solve_params.items()}
    return _SOLVE_PARAMS.dump_json(plain).decode()


def build_workflow_run(row: Row[Any]) -> WorkflowRunRecord:
    request = WorkflowRunRequest(
        project=row.project,
        workflow_name=row.workflow_name,
        workflow_version_id=row.workflow_version_id,
        workflow_first_version_id=row.workflow_first_version_id,
        code_hash=row.code_hash,
        values=_VALUES.validate_json(row.values_json),
        steps=_STEPS.validate_json(row.steps_json),
        solve_params=_SOLVE_PARAMS.validate_json(row.solve_params_json),
        up_to_step_key=row.up_to_step_key,
        from_run_id=row.from_run_id,
        from_step_key=row.from_step_key,
        given_variable_names=_parse_given_variable_names(row.given_variable_names_json),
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
        outputs_used_at=parse_timestamp(row.outputs_used_at),
        outputs_deleted_at=parse_timestamp(row.outputs_deleted_at),
    )


def _parse_given_variable_names(text: str | None) -> tuple[str, ...] | None:
    return None if text is None else _GIVEN_VARIABLE_NAMES.validate_json(text)


def build_saved_step_output(row: Row[Any]) -> SavedStepOutput:
    return SavedStepOutput(
        workflow_run_id=row.run_id,
        step_key=row.step_key,
        project=row.project,
        workflow_name=row.workflow_name,
        workflow_version_id=row.workflow_version_id,
        network=NetworkRef(
            project=row.network_project, name=row.network_name, version_id=row.version_id
        ),
        saved_at=parse_time(row.saved_at),
    )


def find_refused_create(
    request: WorkflowRunRequest, run_id: str, *, is_run_id_held: bool, live_run_id: str | None
) -> Exception | None:
    """Which refusal a violated constraint on ``create`` is, read from what the store holds
    now. The run id comes first, because the store's contract names that refusal and the
    live-run guard must not take it over. ``None`` when neither holds: the run that blocked
    this one ended between the insert and these reads, so the caller raises the constraint
    failure itself rather than naming a run that was never created."""
    if is_run_id_held:
        return WorkflowRunAlreadyExistsError(run_id)
    if live_run_id is None:
        return None
    project, name = request.project, request.workflow_name
    assert project is not None and name is not None  # the request model refuses any other
    return WorkflowRunInProgressError(WorkflowKey(project, name), live_run_id)


# A PostgreSQL btree index row holds 2704 bytes, and the key has a unique index of its own,
# so a longer key would fail the insert with a database error instead of a typed refusal.
IDEMPOTENCY_KEY_BYTES: Final = 2000


def validate_idempotency_key(idempotency_key: str | None) -> None:
    """An unset or defaulted config value looks like the empty string, and claiming it would
    collapse unrelated runs onto one; a caller wanting no deduplication passes None."""
    if idempotency_key is None:
        return
    if not idempotency_key:
        raise EmptyIdempotencyKeyError
    validate_storable_text(idempotency_key)
    held = len(idempotency_key.encode("utf-8"))
    if held > IDEMPOTENCY_KEY_BYTES:
        raise IdempotencyKeyTooLongError(held, IDEMPOTENCY_KEY_BYTES)


def validate_claimed_run(
    claimed: WorkflowRunRecord, request: WorkflowRunRequest, idempotency_key: str
) -> WorkflowRunRecord:
    """The run the key already holds, when it ran the same request. Answering the first run
    for another request would answer for something other than what was asked for."""
    if _build_comparable(claimed.request) != _build_comparable(request):
        raise IdempotencyConflictError(idempotency_key)
    return claimed


def _build_comparable(request: WorkflowRunRequest) -> tuple[object, ...]:
    """The request in the form the store holds it, because Python compares ``True`` equal to
    ``1`` while the stored JSON keeps them apart. Each serialised part is read back and
    sorted by key, because the JSON keeps the order a caller wrote its keys in and two
    requests that compare equal can write them in two orders. A stored workflow is named by
    its first version, which no rename changes, and a builder by its name."""
    first_version_id = request.workflow_first_version_id
    return (
        request.project,
        ("name", request.workflow_name)
        if first_version_id is None
        else ("first version", first_version_id),
        request.workflow_version_id,
        request.code_hash,
        _build_sorted(serialize_values(request.values)),
        _build_sorted(serialize_steps(request.steps)),
        _build_sorted(serialize_solve_params(request.solve_params)),
        request.up_to_step_key,
        request.from_run_id,
        request.from_step_key,
        request.given_variable_names,
    )


def _build_sorted(serialized: str) -> str:
    """The same JSON with every object's keys in one order, so only the values decide."""
    return json.dumps(json.loads(serialized), sort_keys=True, separators=(",", ":"))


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
