from __future__ import annotations

import logging
from collections.abc import Collection, Sequence
from datetime import UTC, datetime
from itertools import batched
from typing import Final

from sqlalchemy import Connection, Update
from sqlalchemy.dialects.sqlite import insert as build_sqlite_insert
from sqlalchemy.exc import IntegrityError
from tz_ps_models import (
    RecordResult,
    StepRecord,
    WorkflowReportRecord,
    WorkflowRunRecord,
    WorkflowRunRequest,
    WorkflowRunStatus,
    validate_storable_text,
)

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._workflow_run_records import (
    build_workflow_report,
    build_workflow_run,
    log_refused_end,
    parse_step_or_none,
    parse_workflow_run_or_none,
)
from tz_ps_datawarehouse.adapters.outbound._workflow_run_statements import (
    WorkflowRunStatements,
    WorkflowRunTables,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_engine, migrate
from tz_ps_datawarehouse.adapters.outbound.sqlite._schema import (
    EXECUTOR_HEARTBEATS,
    WORKFLOW_REPORTS,
    WORKFLOW_RUNS,
    WORKFLOW_STEPS,
)
from tz_ps_datawarehouse.errors import WorkflowRunAlreadyExistsError, WorkflowRunNotFoundError
from tz_ps_datawarehouse.workflow_run_store import WorkflowRunFilter, WorkflowRunStore

logger = logging.getLogger(__name__)

STATEMENTS: Final = WorkflowRunStatements(
    WorkflowRunTables(WORKFLOW_RUNS, WORKFLOW_STEPS, EXECUTOR_HEARTBEATS, WORKFLOW_REPORTS),
    datetime.isoformat,
    build_sqlite_insert,
)

# A step row binds 10 values, and SQLite before 3.32 takes 999 in one statement.
_STEPS_PER_STATEMENT: Final = 99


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
                connection.execute(STATEMENTS.build_run_insert(created))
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
            rows = connection.execute(STATEMENTS.build_steps_query(run_id))
            steps = [parse_step_or_none(row) for row in rows]
        return [step for step in steps if step is not None]

    def mark_running(self, run_id: str) -> WorkflowRunStatus:
        with self._engine.begin() as connection:
            if not connection.execute(STATEMENTS.build_start(run_id)).rowcount:
                return _get_run(connection, run_id).status
        logger.info("workflow run %r is running", run_id)
        return WorkflowRunStatus.RUNNING

    def record_steps(self, run_id: str, steps: Sequence[StepRecord]) -> None:
        with self._engine.begin() as connection:
            _get_run(connection, run_id)
            for chunk in batched(steps, _STEPS_PER_STATEMENT, strict=False):
                connection.execute(STATEMENTS.build_step_upsert(run_id, chunk))
        logger.debug("recorded %d steps of workflow run %r", len(steps), run_id)

    def record_report(
        self, run_id: str, step_key: str, report_json: str, *, held_by: str | None = None
    ) -> None:
        """A run that changed hands keeps the report of the executor that holds it now, so a
        write from an executor that lost the run is dropped."""
        validate_storable_text(step_key)
        validate_storable_text(report_json)
        with self._engine.begin() as connection:
            record = _get_run(connection, run_id)
            if held_by is not None and record.executor_id != held_by:
                logger.debug(
                    "dropped the report of %r of workflow run %r: %r holds it, not %r",
                    step_key,
                    run_id,
                    record.executor_id,
                    held_by,
                )
                return
            connection.execute(STATEMENTS.build_report_upsert(run_id, step_key, report_json))
        logger.debug("recorded the report of %r of workflow run %r", step_key, run_id)

    def find_report(self, run_id: str, step_key: str) -> WorkflowReportRecord | None:
        with self._engine.connect() as connection:
            _get_run(connection, run_id)
            row = connection.execute(STATEMENTS.build_report_query(run_id, step_key)).first()
        return None if row is None else build_workflow_report(row)

    def list_reports(self, run_id: str) -> list[WorkflowReportRecord]:
        with self._engine.connect() as connection:
            _get_run(connection, run_id)
            rows = connection.execute(STATEMENTS.build_reports_query(run_id))
            return [build_workflow_report(row) for row in rows]

    def list_unowned_runs(self, live_executor_ids: Collection[str]) -> list[WorkflowRunRecord]:
        with self._engine.connect() as connection:
            rows = connection.execute(STATEMENTS.build_unowned_query(live_executor_ids))
            return [build_workflow_run(row) for row in rows]

    def record_takeover(self, run_id: str, held_by: str | None, executor_id: str) -> RecordResult:
        validate_storable_text(executor_id)
        result = self._write_held_run(
            run_id, STATEMENTS.build_takeover(run_id, held_by, executor_id)
        )
        if result is RecordResult.APPLIED:
            logger.info(
                "executor %s took over workflow run %r from %s", executor_id, run_id, held_by
            )
        return result

    def record_note(self, run_id: str, held_by: str | None, note: str) -> RecordResult:
        validate_storable_text(note)
        return self._write_held_run(run_id, STATEMENTS.build_note(run_id, held_by, note))

    def record_cancel_request(self, run_id: str) -> RecordResult:
        result = self._write_held_run(run_id, STATEMENTS.build_cancel_request(run_id))
        if result is RecordResult.APPLIED:
            logger.info("a cancel of workflow run %r is requested", run_id)
        return result

    def _write_held_run(self, run_id: str, write: Update) -> RecordResult:
        with self._engine.begin() as connection:
            if not connection.execute(write).rowcount:
                _get_run(connection, run_id)
                return RecordResult.CONFLICT
        return RecordResult.APPLIED

    def record_outcome(
        self, run_id: str, held_by: str | None, status: WorkflowRunStatus, note: str | None = None
    ) -> RecordResult:
        if not status.is_terminal:
            raise ValueError(f"{status.value} is not an end of a workflow run")
        if note is not None:
            validate_storable_text(note)
        end = STATEMENTS.build_outcome(run_id, held_by, status, note)
        with self._engine.begin() as connection:
            if not connection.execute(end).rowcount:
                return log_refused_end(_get_run(connection, run_id), held_by, status)
        logger.info("workflow run %r ended %s", run_id, status.value)
        return RecordResult.APPLIED

    def list(
        self, filter: WorkflowRunFilter | None = None, *, offset: int = 0, limit: int | None = None
    ) -> list[WorkflowRunRecord]:
        statement = STATEMENTS.build_run_list_query(filter, offset, limit)
        with self._engine.connect() as connection:
            runs = [parse_workflow_run_or_none(row) for row in connection.execute(statement)]
        return [run for run in runs if run is not None]

    def read_count(self, filter: WorkflowRunFilter | None = None) -> int:
        statement = STATEMENTS.build_run_count_query(filter)
        with self._engine.connect() as connection:
            return int(connection.execute(statement).scalar_one())


def _get_run(connection: Connection, run_id: str) -> WorkflowRunRecord:
    row = connection.execute(STATEMENTS.build_run_query(run_id)).one_or_none()
    if row is None:
        raise_logged(logger, WorkflowRunNotFoundError(run_id))
    return build_workflow_run(row)
