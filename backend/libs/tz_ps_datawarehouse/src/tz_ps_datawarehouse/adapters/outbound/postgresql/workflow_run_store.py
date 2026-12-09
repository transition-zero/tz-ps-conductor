"""Workflow runs in the warehouse's PostgreSQL database, migrated by the same revisions."""

from __future__ import annotations

import logging
from collections.abc import Sequence
from datetime import UTC, datetime
from itertools import batched
from typing import Any, Final

from sqlalchemy import Row, Update
from sqlalchemy.dialects.postgresql import insert as build_postgresql_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine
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
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import LoopBoundEngine
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import (
    EXECUTOR_HEARTBEATS,
    WORKFLOW_REPORTS,
    WORKFLOW_RUN_SAVES,
    WORKFLOW_RUNS,
    WORKFLOW_STEPS,
)
from tz_ps_datawarehouse.adapters.outbound.sync_wrappers import SyncWorkflowRunStore
from tz_ps_datawarehouse.errors import WorkflowRunNotFoundError
from tz_ps_datawarehouse.workflow_run_store import (
    AsyncWorkflowRunStore,
    SavedStepOutputFilter,
    WorkflowRunFilter,
    WorkflowRunStore,
)

logger = logging.getLogger(__name__)


def _serialize_time(at: datetime) -> datetime:
    return at


STATEMENTS: Final = WorkflowRunStatements(
    WorkflowRunTables(
        WORKFLOW_RUNS, WORKFLOW_STEPS, EXECUTOR_HEARTBEATS, WORKFLOW_REPORTS, WORKFLOW_RUN_SAVES
    ),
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
            await self._write_the_run_row(created, idempotency_key)
        except IntegrityError as refused:
            return await self._get_the_claimed_run(
                created, request, run_id, idempotency_key, refused
            )
        logger.info("queued workflow run %r", run_id)
        return created

    async def _write_the_run_row(
        self, created: WorkflowRunRecord, idempotency_key: str | None
    ) -> None:
        async with self._engine.begin() as connection:
            await connection.execute(STATEMENTS.build_run_insert(created, idempotency_key))

    async def _get_the_claimed_run(
        self,
        created: WorkflowRunRecord,
        request: WorkflowRunRequest,
        run_id: str,
        idempotency_key: str | None,
        cause: IntegrityError,
    ) -> WorkflowRunRecord:
        """Keeps the contract that ``SqliteWorkflowRunStore`` documents for its namesake."""
        claimed = await self._find_claimed(request, idempotency_key)
        if claimed is not None:
            return claimed
        refusal = await self._find_the_refusal(request, run_id)
        if refusal is not None:
            raise_logged(logger, refusal, cause)
        try:
            await self._write_the_run_row(created, idempotency_key)
        except IntegrityError as refused:
            return await self._raise_or_get_the_claimed_run(
                request, run_id, idempotency_key, refused
            )
        logger.info("queued workflow run %r", run_id)
        return created

    async def _raise_or_get_the_claimed_run(
        self,
        request: WorkflowRunRequest,
        run_id: str,
        idempotency_key: str | None,
        cause: IntegrityError,
    ) -> WorkflowRunRecord:
        claimed = await self._find_claimed(request, idempotency_key)
        if claimed is not None:
            return claimed
        refusal = await self._find_the_refusal(request, run_id)
        if refusal is None:
            raise cause
        raise_logged(logger, refusal, cause)

    async def _find_the_refusal(self, request: WorkflowRunRequest, run_id: str) -> Exception | None:
        async with self._engine.connect() as connection:
            found = await connection.execute(STATEMENTS.build_run_query(run_id))
            live = await connection.execute(STATEMENTS.build_live_run_of_workflow_query(request))
            return find_refused_create(
                request,
                run_id,
                is_run_id_held=found.one_or_none() is not None,
                live_run_id=live.scalar_one_or_none(),
            )

    async def find_by_idempotency_key(self, idempotency_key: str) -> WorkflowRunRecord | None:
        validate_idempotency_key(idempotency_key)
        async with self._engine.connect() as connection:
            found = await connection.execute(STATEMENTS.build_claimed_run_query(idempotency_key))
            row = found.one_or_none()
        return None if row is None else build_workflow_run(row)

    async def _find_claimed(
        self, request: WorkflowRunRequest, idempotency_key: str | None
    ) -> WorkflowRunRecord | None:
        if idempotency_key is None:
            return None
        async with self._engine.connect() as connection:
            found = await connection.execute(STATEMENTS.build_claimed_run_query(idempotency_key))
            row = found.one_or_none()
        if row is None:
            return None
        return validate_claimed_run(build_workflow_run(row), request, idempotency_key)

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

    async def record_steps(self, run_id: str, steps: Sequence[StepRecord]) -> RecordResult:
        async with self._engine.begin() as connection:
            # The same lock the delete takes, so the two cannot interleave.
            if (await _get_locked_run(connection, run_id)).status.is_terminal:
                logger.info("workflow run %r ended, so its late steps are not written", run_id)
                return RecordResult.CONFLICT
            for chunk in batched(steps, _STEPS_PER_STATEMENT, strict=False):
                await connection.execute(STATEMENTS.build_step_upsert(run_id, chunk))
        logger.debug("recorded %d steps of workflow run %r", len(steps), run_id)
        return RecordResult.APPLIED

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

    async def list_unowned_runs(self, since: float) -> list[WorkflowRunRecord]:
        async with self._engine.connect() as connection:
            rows = await connection.execute(STATEMENTS.build_unowned_query(since))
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

    async def record_cancel(self, run_id: str, since: float) -> RecordResult:
        async with self._engine.begin() as connection:
            marking = await connection.execute(STATEMENTS.build_cancel_request(run_id))
            if not marking.rowcount:
                await _get_run(connection, run_id)
                return RecordResult.CONFLICT
            ending = await connection.execute(STATEMENTS.build_unheld_cancel(run_id, since))
            if ending.rowcount:
                await connection.execute(STATEMENTS.build_running_steps_cancel(run_id))
        logger.info("a cancel of workflow run %r is requested", run_id)
        if ending.rowcount:
            logger.info("workflow run %r ended cancelled: no live process holds it", run_id)
        return RecordResult.APPLIED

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

    async def record_saved_step_output(self, saved: SavedStepOutput) -> None:
        async with self._engine.begin() as connection:
            written = await connection.execute(STATEMENTS.build_save_upsert(saved))
        if not written.rowcount:
            # Nothing written is either a run the store does not hold or a replay of the save.
            async with self._engine.connect() as connection:
                await _get_run(connection, saved.workflow_run_id)
        logger.info(
            "workflow run %r saved the output of %r as %r",
            saved.workflow_run_id,
            saved.step_key,
            saved.network.name,
        )

    async def list_saved_step_outputs(
        self, filter: SavedStepOutputFilter | None = None
    ) -> list[SavedStepOutput]:
        async with self._engine.connect() as connection:
            rows = await connection.execute(STATEMENTS.build_saves_query(filter))
            return [build_saved_step_output(row) for row in rows]

    async def record_outputs_used(self, run_id: str, used_at: datetime) -> RecordResult:
        use = STATEMENTS.build_outputs_use(run_id, used_at)
        async with self._engine.begin() as connection:
            if not (await connection.execute(use)).rowcount:
                await _get_run(connection, run_id)
                return RecordResult.CONFLICT
        return RecordResult.APPLIED

    async def list_runs_with_unused_outputs(
        self, unused_since: datetime
    ) -> list[WorkflowRunRecord]:
        statement = STATEMENTS.build_unused_outputs_query(unused_since)
        async with self._engine.connect() as connection:
            rows = await connection.execute(statement)
            runs = [parse_workflow_run_or_none(row) for row in rows]
        return [run for run in runs if run is not None]

    async def mark_outputs_deleted(self, run_id: str, used_at: datetime | None) -> RecordResult:
        deletion = STATEMENTS.build_outputs_deletion(run_id, used_at)
        async with self._engine.begin() as connection:
            if not (await connection.execute(deletion)).rowcount:
                await _get_run(connection, run_id)
                return RecordResult.CONFLICT
        logger.info("deleted the step outputs of workflow run %r", run_id)
        return RecordResult.APPLIED

    async def list_expired_runs(self, retention: RunRetention, now: datetime) -> list[str]:
        statement = STATEMENTS.build_expired_runs_query(retention, now)
        async with self._engine.connect() as connection:
            return list((await connection.execute(statement)).scalars())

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

    async def delete(self, run_id: str) -> None:
        async with self._engine.begin() as connection:
            # Locked, so a record_steps that read the run finishes before the steps go,
            # and the next one finds no run.
            await _get_locked_run(connection, run_id)
            await connection.execute(STATEMENTS.build_steps_delete(run_id))
            await connection.execute(STATEMENTS.build_run_delete(run_id))
        logger.info("deleted workflow run %r", run_id)


async def _get_run(connection: AsyncConnection, run_id: str) -> WorkflowRunRecord:
    found = await connection.execute(STATEMENTS.build_run_query(run_id))
    return _build_run_or_raise(run_id, found.one_or_none())


async def _get_locked_run(connection: AsyncConnection, run_id: str) -> WorkflowRunRecord:
    """Locks the run row, so a cancel cannot end the run between the read of its status and
    the write that the read allows."""
    found = await connection.execute(STATEMENTS.build_run_query(run_id).with_for_update())
    return _build_run_or_raise(run_id, found.one_or_none())


def _build_run_or_raise(run_id: str, row: Row[Any] | None) -> WorkflowRunRecord:
    if row is None:
        raise_logged(logger, WorkflowRunNotFoundError(run_id))
    return build_workflow_run(row)
