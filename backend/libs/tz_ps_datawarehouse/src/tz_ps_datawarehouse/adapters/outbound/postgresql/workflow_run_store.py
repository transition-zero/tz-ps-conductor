"""Workflow runs in the warehouse's PostgreSQL database, migrated by the same revisions."""

from __future__ import annotations

import logging
from collections.abc import Collection, Sequence
from datetime import UTC, datetime
from itertools import batched
from typing import Final

from sqlalchemy import Update
from sqlalchemy.dialects.postgresql import insert as build_postgresql_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine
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
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import LoopBoundEngine
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import (
    EXECUTOR_HEARTBEATS,
    WORKFLOW_REPORTS,
    WORKFLOW_RUNS,
    WORKFLOW_STEPS,
)
from tz_ps_datawarehouse.adapters.outbound.sync_wrappers import SyncWorkflowRunStore
from tz_ps_datawarehouse.errors import WorkflowRunAlreadyExistsError, WorkflowRunNotFoundError
from tz_ps_datawarehouse.workflow_run_store import (
    AsyncWorkflowRunStore,
    WorkflowRunFilter,
    WorkflowRunStore,
)

logger = logging.getLogger(__name__)


def _serialize_time(at: datetime) -> datetime:
    return at


STATEMENTS: Final = WorkflowRunStatements(
    WorkflowRunTables(WORKFLOW_RUNS, WORKFLOW_STEPS, EXECUTOR_HEARTBEATS, WORKFLOW_REPORTS),
    _serialize_time,
    build_postgresql_insert,
)

# asyncpg takes at most 32,767 parameters in one statement, and a step row takes ten.
_STEPS_PER_STATEMENT: Final = 3_000


def build_postgresql_workflow_run_store(started: LoopBoundEngine) -> WorkflowRunStore:
    """Every call runs on the engine's loop thread; whoever started the engine stops it."""
    return SyncWorkflowRunStore(PostgresqlWorkflowRunStore(started.engine), started.loop_thread)


class PostgresqlWorkflowRunStore(AsyncWorkflowRunStore):
    def __init__(self, engine: AsyncEngine) -> None:
        self._engine = engine

    async def create(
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
            async with self._engine.begin() as connection:
                await connection.execute(STATEMENTS.build_run_insert(created))
        except IntegrityError as duplicate:
            raise_logged(logger, WorkflowRunAlreadyExistsError(run_id), duplicate)
        logger.info("queued workflow run %r", run_id)
        return created

    async def get(self, run_id: str) -> WorkflowRunRecord:
        async with self._engine.connect() as connection:
            return await _get_run(connection, run_id)

    async def list_steps(self, run_id: str) -> list[StepRecord]:
        async with self._engine.connect() as connection:
            await _get_run(connection, run_id)
            rows = await connection.execute(STATEMENTS.build_steps_query(run_id))
            steps = [parse_step_or_none(row) for row in rows]
        return [step for step in steps if step is not None]

    async def mark_running(self, run_id: str) -> WorkflowRunStatus:
        async with self._engine.begin() as connection:
            if not (await connection.execute(STATEMENTS.build_start(run_id))).rowcount:
                return (await _get_run(connection, run_id)).status
        logger.info("workflow run %r is running", run_id)
        return WorkflowRunStatus.RUNNING

    async def record_steps(self, run_id: str, steps: Sequence[StepRecord]) -> None:
        async with self._engine.begin() as connection:
            await _get_run(connection, run_id)
            for chunk in batched(steps, _STEPS_PER_STATEMENT, strict=False):
                await connection.execute(STATEMENTS.build_step_upsert(run_id, chunk))
        logger.debug("recorded %d steps of workflow run %r", len(steps), run_id)

    async def record_report(
        self, run_id: str, step_key: str, report_json: str, *, held_by: str | None = None
    ) -> None:
        """A run that changed hands keeps the report of the executor that holds it now, so a
        write from an executor that lost the run is dropped."""
        validate_storable_text(step_key)
        validate_storable_text(report_json)
        async with self._engine.begin() as connection:
            await _get_run(connection, run_id)
            if held_by is not None:
                held = (
                    await connection.execute(STATEMENTS.build_owned_run_lock(run_id, held_by))
                ).first()
                if held is None:
                    logger.debug(
                        "dropped the report of %r of workflow run %r: %r no longer holds it",
                        step_key,
                        run_id,
                        held_by,
                    )
                    return
            written = (
                await connection.execute(
                    STATEMENTS.build_report_upsert(run_id, step_key, report_json, held_by=held_by)
                )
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

    async def find_report(self, run_id: str, step_key: str) -> WorkflowReportRecord | None:
        async with self._engine.connect() as connection:
            await _get_run(connection, run_id)
            found = await connection.execute(STATEMENTS.build_report_query(run_id, step_key))
            row = found.first()
        return None if row is None else build_workflow_report(row)

    async def list_reports(self, run_id: str) -> list[WorkflowReportRecord]:
        async with self._engine.connect() as connection:
            await _get_run(connection, run_id)
            rows = await connection.execute(STATEMENTS.build_reports_query(run_id))
            return [build_workflow_report(row) for row in rows]

    async def list_unowned_runs(
        self, live_executor_ids: Collection[str]
    ) -> list[WorkflowRunRecord]:
        async with self._engine.connect() as connection:
            rows = await connection.execute(STATEMENTS.build_unowned_query(live_executor_ids))
            return [build_workflow_run(row) for row in rows]

    async def record_takeover(
        self, run_id: str, held_by: str | None, executor_id: str
    ) -> RecordResult:
        validate_storable_text(executor_id)
        result = await self._write_held_run(
            run_id, STATEMENTS.build_takeover(run_id, held_by, executor_id)
        )
        if result is RecordResult.APPLIED:
            logger.info(
                "executor %s took over workflow run %r from %s", executor_id, run_id, held_by
            )
        return result

    async def record_note(self, run_id: str, held_by: str | None, note: str) -> RecordResult:
        validate_storable_text(note)
        return await self._write_held_run(run_id, STATEMENTS.build_note(run_id, held_by, note))

    async def record_cancel_request(self, run_id: str) -> RecordResult:
        result = await self._write_held_run(run_id, STATEMENTS.build_cancel_request(run_id))
        if result is RecordResult.APPLIED:
            logger.info("a cancel of workflow run %r is requested", run_id)
        return result

    async def _write_held_run(self, run_id: str, write: Update) -> RecordResult:
        async with self._engine.begin() as connection:
            if not (await connection.execute(write)).rowcount:
                await _get_run(connection, run_id)
                return RecordResult.CONFLICT
        return RecordResult.APPLIED

    async def record_outcome(
        self, run_id: str, held_by: str | None, status: WorkflowRunStatus, note: str | None = None
    ) -> RecordResult:
        if not status.is_terminal:
            raise ValueError(f"{status.value} is not an end of a workflow run")
        if note is not None:
            validate_storable_text(note)
        end = STATEMENTS.build_outcome(run_id, held_by, status, note)
        async with self._engine.begin() as connection:
            if not (await connection.execute(end)).rowcount:
                return log_refused_end(await _get_run(connection, run_id), held_by, status)
        logger.info("workflow run %r ended %s", run_id, status.value)
        return RecordResult.APPLIED

    async def list(
        self, filter: WorkflowRunFilter | None = None, *, offset: int = 0, limit: int | None = None
    ) -> list[WorkflowRunRecord]:
        statement = STATEMENTS.build_run_list_query(filter, offset, limit)
        async with self._engine.connect() as connection:
            rows = await connection.execute(statement)
            runs = [parse_workflow_run_or_none(row) for row in rows]
        return [run for run in runs if run is not None]

    async def read_count(self, filter: WorkflowRunFilter | None = None) -> int:
        statement = STATEMENTS.build_run_count_query(filter)
        async with self._engine.connect() as connection:
            return int((await connection.execute(statement)).scalar_one())


async def _get_run(connection: AsyncConnection, run_id: str) -> WorkflowRunRecord:
    row = (await connection.execute(STATEMENTS.build_run_query(run_id))).one_or_none()
    if row is None:
        raise_logged(logger, WorkflowRunNotFoundError(run_id))
    return build_workflow_run(row)
