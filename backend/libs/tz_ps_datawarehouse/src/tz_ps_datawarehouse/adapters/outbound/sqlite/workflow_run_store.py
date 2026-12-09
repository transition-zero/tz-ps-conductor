from __future__ import annotations

import logging
from collections.abc import Sequence
from datetime import UTC, datetime
from itertools import batched
from typing import Final

from sqlalchemy import Connection, Update
from sqlalchemy.dialects.sqlite import insert as build_sqlite_insert
from sqlalchemy.exc import IntegrityError
from tz_ps_models import (
    RecordResult,
    RunRetention,
    SavedStepOutput,
    StepRecord,
    WorkflowReportRecord,
    WorkflowRunRecord,
    WorkflowRunRequest,
    WorkflowRunStatus,
    validate_storable_text,
)

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._workflow_run_records import (
    build_saved_step_output,
    build_workflow_report,
    build_workflow_run,
    find_refused_create,
    log_refused_end,
    parse_step_or_none,
    parse_workflow_run_or_none,
    validate_claimed_run,
    validate_idempotency_key,
)
from tz_ps_datawarehouse.adapters.outbound._workflow_run_statements import (
    WorkflowRunStatements,
    WorkflowRunTables,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_engine, migrate
from tz_ps_datawarehouse.adapters.outbound.sqlite._schema import (
    EXECUTOR_HEARTBEATS,
    WORKFLOW_REPORTS,
    WORKFLOW_RUN_SAVES,
    WORKFLOW_RUNS,
    WORKFLOW_STEPS,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite._times import serialize_time
from tz_ps_datawarehouse.errors import WorkflowRunNotFoundError
from tz_ps_datawarehouse.workflow_run_store import (
    SavedStepOutputFilter,
    WorkflowRunFilter,
    WorkflowRunStore,
)

logger = logging.getLogger(__name__)


def _serialize_time(at: datetime) -> str:
    """To UTC first: the column is text, so a comparison reads the offset as characters."""
    return at.astimezone(UTC).isoformat()


STATEMENTS: Final = WorkflowRunStatements(
    WorkflowRunTables(
        WORKFLOW_RUNS, WORKFLOW_STEPS, EXECUTOR_HEARTBEATS, WORKFLOW_REPORTS, WORKFLOW_RUN_SAVES
    ),
    serialize_time,
    build_sqlite_insert,
)

# A step row binds 10 values, and SQLite before 3.32 takes 999 in one statement.
_STEPS_PER_STATEMENT: Final = 99


class SqliteWorkflowRunStore(WorkflowRunStore):
    def __init__(self, url: str) -> None:
        self._engine = build_engine(url)
        migrate(self._engine)

    def create(
        self,
        run_id: str,
        request: WorkflowRunRequest,
        *,
        executor_id: str,
        idempotency_key: str | None = None,
    ) -> WorkflowRunRecord:
        for text in (run_id, executor_id):
            validate_storable_text(text)
        validate_idempotency_key(idempotency_key)
        created = WorkflowRunRecord(
            run_id=run_id,
            request=request,
            status=WorkflowRunStatus.QUEUED,
            created_at=datetime.now(UTC),
            executor_id=executor_id,
        )
        try:
            self._write_the_run_row(created, idempotency_key)
        except IntegrityError as refused:
            return self._get_the_claimed_run(created, request, run_id, idempotency_key, refused)
        logger.info("queued workflow run %r", run_id)
        return created

    def _write_the_run_row(self, created: WorkflowRunRecord, idempotency_key: str | None) -> None:
        with self._engine.begin() as connection:
            connection.execute(STATEMENTS.build_run_insert(created, idempotency_key))

    def _get_the_claimed_run(
        self,
        created: WorkflowRunRecord,
        request: WorkflowRunRequest,
        run_id: str,
        idempotency_key: str | None,
        cause: IntegrityError,
    ) -> WorkflowRunRecord:
        """A claim this call lost answers the run that won it. Otherwise the run that blocked
        this one can have ended between the refused write and this read, which leaves the
        workflow free, so the write runs once more rather than answering a database error
        that the ``create`` contract does not name."""
        claimed = self._find_claimed(request, idempotency_key)
        if claimed is not None:
            return claimed
        refusal = self._find_the_refusal(request, run_id)
        if refusal is not None:
            raise_logged(logger, refusal, cause)
        try:
            self._write_the_run_row(created, idempotency_key)
        except IntegrityError as refused:
            return self._raise_or_get_the_claimed_run(request, run_id, idempotency_key, refused)
        logger.info("queued workflow run %r", run_id)
        return created

    def _raise_or_get_the_claimed_run(
        self,
        request: WorkflowRunRequest,
        run_id: str,
        idempotency_key: str | None,
        cause: IntegrityError,
    ) -> WorkflowRunRecord:
        claimed = self._find_claimed(request, idempotency_key)
        if claimed is not None:
            return claimed
        refusal = self._find_the_refusal(request, run_id)
        if refusal is None:
            raise cause
        raise_logged(logger, refusal, cause)

    def _find_the_refusal(self, request: WorkflowRunRequest, run_id: str) -> Exception | None:
        with self._engine.connect() as connection:
            held = connection.execute(STATEMENTS.build_run_query(run_id)).one_or_none()
            live = connection.execute(STATEMENTS.build_live_run_of_workflow_query(request))
            return find_refused_create(
                request,
                run_id,
                is_run_id_held=held is not None,
                live_run_id=live.scalar_one_or_none(),
            )

    def find_by_idempotency_key(self, idempotency_key: str) -> WorkflowRunRecord | None:
        validate_idempotency_key(idempotency_key)
        with self._engine.connect() as connection:
            row = connection.execute(
                STATEMENTS.build_claimed_run_query(idempotency_key)
            ).one_or_none()
        return None if row is None else build_workflow_run(row)

    def _find_claimed(
        self, request: WorkflowRunRequest, idempotency_key: str | None
    ) -> WorkflowRunRecord | None:
        if idempotency_key is None:
            return None
        with self._engine.connect() as connection:
            row = connection.execute(
                STATEMENTS.build_claimed_run_query(idempotency_key)
            ).one_or_none()
        if row is None:
            return None
        return validate_claimed_run(build_workflow_run(row), request, idempotency_key)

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

    def record_steps(self, run_id: str, steps: Sequence[StepRecord]) -> RecordResult:
        with self._engine.begin() as connection:
            # Takes the write lock before the read, because pysqlite emits BEGIN for DML only,
            # so a cancel could otherwise end the run between that read and the insert.
            connection.exec_driver_sql("BEGIN IMMEDIATE")
            if _get_run(connection, run_id).status.is_terminal:
                logger.info("workflow run %r ended, so its late steps are not written", run_id)
                return RecordResult.CONFLICT
            for chunk in batched(steps, _STEPS_PER_STATEMENT, strict=False):
                connection.execute(STATEMENTS.build_step_upsert(run_id, chunk))
        logger.debug("recorded %d steps of workflow run %r", len(steps), run_id)
        return RecordResult.APPLIED

    def record_report(
        self, run_id: str, step_key: str, report_json: str, *, held_by: str | None = None
    ) -> None:
        """A run that changed hands keeps the report of the executor that holds it now, so a
        write from an executor that lost the run is dropped."""
        validate_storable_text(step_key)
        validate_storable_text(report_json)
        with self._engine.begin() as connection:
            _get_run(connection, run_id)
            written = connection.execute(
                STATEMENTS.build_report_upsert(run_id, step_key, report_json, held_by=held_by)
            ).rowcount
        if held_by is not None and written == 0:
            logger.debug(
                "dropped the report of %r of workflow run %r: %r no longer holds it",
                step_key,
                run_id,
                held_by,
            )
            return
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

    def list_unowned_runs(self, since: float) -> list[WorkflowRunRecord]:
        with self._engine.connect() as connection:
            rows = connection.execute(STATEMENTS.build_unowned_query(since))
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

    def record_cancel(self, run_id: str, since: float) -> RecordResult:
        with self._engine.begin() as connection:
            marked = connection.execute(STATEMENTS.build_cancel_request(run_id)).rowcount
            if not marked:
                _get_run(connection, run_id)
                return RecordResult.CONFLICT
            ended = connection.execute(STATEMENTS.build_unheld_cancel(run_id, since)).rowcount
            if ended:
                connection.execute(STATEMENTS.build_running_steps_cancel(run_id))
        logger.info("a cancel of workflow run %r is requested", run_id)
        if ended:
            logger.info("workflow run %r ended cancelled: no live process holds it", run_id)
        return RecordResult.APPLIED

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

    def record_saved_step_output(self, saved: SavedStepOutput) -> None:
        with self._engine.begin() as connection:
            written = connection.execute(STATEMENTS.build_save_upsert(saved)).rowcount
        if not written:
            # Nothing written is either a run the store does not hold or a replay of the save.
            with self._engine.connect() as connection:
                _get_run(connection, saved.workflow_run_id)
        logger.info(
            "workflow run %r saved the output of %r as %r",
            saved.workflow_run_id,
            saved.step_key,
            saved.network.name,
        )

    def list_saved_step_outputs(
        self, filter: SavedStepOutputFilter | None = None
    ) -> list[SavedStepOutput]:
        with self._engine.connect() as connection:
            rows = connection.execute(STATEMENTS.build_saves_query(filter))
            return [build_saved_step_output(row) for row in rows]

    def record_outputs_used(self, run_id: str, used_at: datetime) -> RecordResult:
        with self._engine.begin() as connection:
            if not connection.execute(STATEMENTS.build_outputs_use(run_id, used_at)).rowcount:
                _get_run(connection, run_id)
                return RecordResult.CONFLICT
        return RecordResult.APPLIED

    def list_runs_with_unused_outputs(self, unused_since: datetime) -> list[WorkflowRunRecord]:
        statement = STATEMENTS.build_unused_outputs_query(unused_since)
        with self._engine.connect() as connection:
            runs = [parse_workflow_run_or_none(row) for row in connection.execute(statement)]
        return [run for run in runs if run is not None]

    def mark_outputs_deleted(self, run_id: str, used_at: datetime | None) -> RecordResult:
        with self._engine.begin() as connection:
            if not connection.execute(STATEMENTS.build_outputs_deletion(run_id, used_at)).rowcount:
                _get_run(connection, run_id)
                return RecordResult.CONFLICT
        logger.info("deleted the step outputs of workflow run %r", run_id)
        return RecordResult.APPLIED

    def list_expired_runs(self, retention: RunRetention, now: datetime) -> list[str]:
        statement = STATEMENTS.build_expired_runs_query(retention, now)
        with self._engine.connect() as connection:
            return list(connection.execute(statement).scalars())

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

    def delete(self, run_id: str) -> None:
        with self._engine.begin() as connection:
            _get_run(connection, run_id)
            connection.execute(STATEMENTS.build_steps_delete(run_id))
            connection.execute(STATEMENTS.build_run_delete(run_id))
        logger.info("deleted workflow run %r", run_id)


def _get_run(connection: Connection, run_id: str) -> WorkflowRunRecord:
    row = connection.execute(STATEMENTS.build_run_query(run_id)).one_or_none()
    if row is None:
        raise_logged(logger, WorkflowRunNotFoundError(run_id))
    return build_workflow_run(row)
