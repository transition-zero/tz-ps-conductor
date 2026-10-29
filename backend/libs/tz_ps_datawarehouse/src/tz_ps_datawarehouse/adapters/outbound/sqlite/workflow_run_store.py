from __future__ import annotations

import logging
from collections.abc import Collection, Sequence
from datetime import UTC, datetime
from typing import Any, Final

from pydantic import JsonValue, TypeAdapter, ValidationError
from sqlalchemy import Connection, Insert, Row, func, insert, or_, select
from sqlalchemy.dialects.sqlite import insert as build_sqlite_insert
from sqlalchemy.exc import IntegrityError
from tz_ps_models import (
    RecordResult,
    RequiredStep,
    StepRecord,
    StepStatus,
    WorkflowRunRecord,
    WorkflowRunRequest,
    WorkflowRunStatus,
    validate_storable_text,
)

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_engine, migrate
from tz_ps_datawarehouse.adapters.outbound.sqlite._schema import WORKFLOW_RUNS, WORKFLOW_STEPS
from tz_ps_datawarehouse.errors import WorkflowRunAlreadyExistsError, WorkflowRunNotFoundError
from tz_ps_datawarehouse.workflow_run_store import WorkflowRunStore

logger = logging.getLogger(__name__)

_LIVE_STATUSES: Final = (WorkflowRunStatus.QUEUED.value, WorkflowRunStatus.RUNNING.value)

_VALUES: Final = TypeAdapter(dict[str, JsonValue])

_STEPS: Final = TypeAdapter(tuple[RequiredStep, ...])

_STEP_FIELDS: Final = frozenset(StepRecord.model_fields)

# A step row binds 8 values, and SQLite before 3.32 takes 999 in one statement.
_STEPS_PER_STATEMENT: Final = 100

# Each field of a step but started_at, which keeps the time the step first started.
_REPLACED_STEP_FIELDS: Final = ("status", "finished_at", "error_type", "error_message", "detail")


class SqliteWorkflowRunStore(WorkflowRunStore):
    def __init__(self, url: str) -> None:
        self._engine = build_engine(url)
        migrate(self._engine)

    def create(
        self, run_id: str, request: WorkflowRunRequest, *, executor_id: str
    ) -> WorkflowRunRecord:
        for text in (run_id, executor_id):
            validate_storable_text(text)
        created = WorkflowRunRecord(
            run_id=run_id,
            request=request,
            status=WorkflowRunStatus.QUEUED,
            created_at=datetime.now(UTC),
            executor_id=executor_id,
        )
        try:
            with self._engine.begin() as connection:
                connection.execute(insert(WORKFLOW_RUNS).values(**_build_run_row(created)))
        except IntegrityError as duplicate:
            raise_logged(logger, WorkflowRunAlreadyExistsError(run_id), duplicate)
        logger.info("queued workflow run %r", run_id)
        return created

    def get(self, run_id: str) -> WorkflowRunRecord:
        with self._engine.connect() as connection:
            return _get_run(connection, run_id)

    def list_steps(self, run_id: str) -> list[StepRecord]:
        with self._engine.connect() as connection:
            _get_run(connection, run_id)
            rows = connection.execute(
                select(WORKFLOW_STEPS)
                .where(WORKFLOW_STEPS.c.run_id == run_id)
                .order_by(WORKFLOW_STEPS.c.sequence)
            )
            steps = [_parse_step_or_none(row) for row in rows]
        return [step for step in steps if step is not None]

    def mark_running(self, run_id: str) -> WorkflowRunStatus:
        with self._engine.begin() as connection:
            # A repeated start must not move the time the run first started.
            started = func.coalesce(WORKFLOW_RUNS.c.started_at, _build_now_timestamp())
            running = {"status": WorkflowRunStatus.RUNNING.value, "started_at": started}
            if not _update_live_run(connection, run_id, running):
                return _get_run(connection, run_id).status
        logger.info("workflow run %r is running", run_id)
        return WorkflowRunStatus.RUNNING

    def record_steps(self, run_id: str, steps: Sequence[StepRecord]) -> None:
        with self._engine.begin() as connection:
            _get_run(connection, run_id)
            for start in range(0, len(steps), _STEPS_PER_STATEMENT):
                chunk = steps[start : start + _STEPS_PER_STATEMENT]
                connection.execute(_build_step_upsert(run_id, chunk))
        logger.debug("recorded %d steps of workflow run %r", len(steps), run_id)

    def list_unowned_runs(self, live_executor_ids: Collection[str]) -> list[WorkflowRunRecord]:
        owner = WORKFLOW_RUNS.c.executor_id
        query = (
            select(WORKFLOW_RUNS)
            .where(
                WORKFLOW_RUNS.c.status.in_(_LIVE_STATUSES),
                or_(owner.is_(None), owner.not_in(list(live_executor_ids))),
            )
            .order_by(WORKFLOW_RUNS.c.created_at, WORKFLOW_RUNS.c.run_id)
        )
        with self._engine.connect() as connection:
            return [_build_run(row) for row in connection.execute(query)]

    def record_takeover(self, run_id: str, held_by: str | None, executor_id: str) -> RecordResult:
        validate_storable_text(executor_id)
        result = self._write_held_run(run_id, held_by, {"executor_id": executor_id, "note": None})
        if result is RecordResult.APPLIED:
            logger.info(
                "executor %s took over workflow run %r from %s", executor_id, run_id, held_by
            )
        return result

    def record_note(self, run_id: str, held_by: str | None, note: str) -> RecordResult:
        validate_storable_text(note)
        return self._write_held_run(run_id, held_by, {"note": note})

    def _write_held_run(
        self, run_id: str, held_by: str | None, values: dict[str, Any]
    ) -> RecordResult:
        with self._engine.begin() as connection:
            if not _update_held_run(connection, run_id, held_by, values):
                _get_run(connection, run_id)
                return RecordResult.CONFLICT
        return RecordResult.APPLIED

    def record_cancel_request(self, run_id: str) -> RecordResult:
        with self._engine.begin() as connection:
            if not _update_live_run(connection, run_id, {"is_cancel_requested": True}):
                _get_run(connection, run_id)
                return RecordResult.CONFLICT
        logger.info("a cancel of workflow run %r is requested", run_id)
        return RecordResult.APPLIED

    def record_outcome(
        self, run_id: str, held_by: str | None, status: WorkflowRunStatus, note: str | None = None
    ) -> RecordResult:
        if not status.is_terminal:
            raise ValueError(f"{status.value} is not an end of a workflow run")
        if note is not None:
            validate_storable_text(note)
        ended = {"status": status.value, "finished_at": _build_now_timestamp(), "note": note}
        with self._engine.begin() as connection:
            if not _update_held_run(connection, run_id, held_by, ended):
                return _log_refused_end(_get_run(connection, run_id), held_by, status)
        logger.info("workflow run %r ended %s", run_id, status.value)
        return RecordResult.APPLIED


def _update_live_run(connection: Connection, run_id: str, values: dict[str, Any]) -> bool:
    return bool(
        connection.execute(
            WORKFLOW_RUNS.update()
            .where(WORKFLOW_RUNS.c.run_id == run_id, WORKFLOW_RUNS.c.status.in_(_LIVE_STATUSES))
            .values(**values)
        ).rowcount
    )


def _update_held_run(
    connection: Connection, run_id: str, held_by: str | None, values: dict[str, Any]
) -> bool:
    owner = WORKFLOW_RUNS.c.executor_id
    held = owner.is_(None) if held_by is None else owner == held_by
    return bool(
        connection.execute(
            WORKFLOW_RUNS.update()
            .where(
                WORKFLOW_RUNS.c.run_id == run_id,
                WORKFLOW_RUNS.c.status.in_(_LIVE_STATUSES),
                held,
            )
            .values(**values)
        ).rowcount
    )


def _get_run(connection: Connection, run_id: str) -> WorkflowRunRecord:
    row = connection.execute(
        select(WORKFLOW_RUNS).where(WORKFLOW_RUNS.c.run_id == run_id)
    ).one_or_none()
    if row is None:
        raise_logged(logger, WorkflowRunNotFoundError(run_id))
    return _build_run(row)


def _build_step_upsert(run_id: str, steps: Sequence[StepRecord]) -> Insert:
    statement = build_sqlite_insert(WORKFLOW_STEPS).values(
        [_build_step_row(run_id, step) for step in steps]
    )
    return statement.on_conflict_do_update(
        index_elements=[WORKFLOW_STEPS.c.run_id, WORKFLOW_STEPS.c.step_key],
        set_={field: statement.excluded[field] for field in _REPLACED_STEP_FIELDS},
        where=WORKFLOW_STEPS.c.status == StepStatus.RUNNING.value,
    )


def _log_refused_end(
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


def _build_now_timestamp() -> str:
    return datetime.now(UTC).isoformat()


def _build_run_row(run: WorkflowRunRecord) -> dict[str, object]:
    return {
        "run_id": run.run_id,
        "code_hash": run.request.code_hash,
        "values_json": _VALUES.dump_json(dict(run.request.values)).decode(),
        "steps_json": _STEPS.dump_json(run.request.steps).decode(),
        "status": run.status.value,
        "created_at": run.created_at.isoformat(),
        "executor_id": run.executor_id,
    }


def _build_run(row: Row[Any]) -> WorkflowRunRecord:
    request = WorkflowRunRequest(
        code_hash=row.code_hash,
        values=_VALUES.validate_json(row.values_json),
        steps=_STEPS.validate_json(row.steps_json),
    )
    return WorkflowRunRecord(
        run_id=row.run_id,
        request=request,
        status=WorkflowRunStatus(row.status),
        created_at=datetime.fromisoformat(row.created_at),
        started_at=_parse_timestamp(row.started_at),
        finished_at=_parse_timestamp(row.finished_at),
        note=row.note,
        executor_id=row.executor_id,
        is_cancel_requested=row.is_cancel_requested,
    )


def _build_step_row(run_id: str, step: StepRecord) -> dict[str, object]:
    return {"run_id": run_id, **step.model_dump(mode="json")}


def _parse_step_or_none(row: Row[Any]) -> StepRecord | None:
    """A step that a newer vocabulary wrote is logged and left out, so it does not fail
    the listing."""
    fields = {field: value for field, value in row._mapping.items() if field in _STEP_FIELDS}
    try:
        return StepRecord.model_validate(fields)
    except ValidationError:
        logger.error("workflow run %r has an unreadable step: %s", row.run_id, fields)
        return None


def _parse_timestamp(value: str | None) -> datetime | None:
    return datetime.fromisoformat(value) if value is not None else None
