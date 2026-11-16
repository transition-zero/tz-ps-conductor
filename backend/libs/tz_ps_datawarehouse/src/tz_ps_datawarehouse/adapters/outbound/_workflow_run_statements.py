"""The workflow run store's statements and the heartbeat store's, over the tables of either
database."""

from __future__ import annotations

from collections.abc import Callable, Collection, Sequence
from datetime import UTC, datetime
from typing import Any, Final, NamedTuple

from sqlalchemy import (
    ColumnElement,
    Delete,
    Insert,
    Select,
    Table,
    Update,
    and_,
    case,
    delete,
    func,
    literal,
    or_,
    select,
)
from sqlalchemy.dialects.postgresql import Insert as PostgresqlInsert
from sqlalchemy.dialects.sqlite import Insert as SqliteInsert
from tz_ps_models import StepRecord, StepStatus, WorkflowRunRecord, WorkflowRunStatus

from tz_ps_datawarehouse.adapters.outbound._workflow_run_records import (
    serialize_item,
    serialize_solve_params,
    serialize_steps,
    serialize_values,
)
from tz_ps_datawarehouse.workflow_run_store import WorkflowRunFilter

_LIVE_STATUSES: Final = (WorkflowRunStatus.QUEUED.value, WorkflowRunStatus.RUNNING.value)

# Each field of a step but started_at, which keeps the time the step first started.
_REPLACED_STEP_FIELDS: Final = (
    "status",
    "finished_at",
    "error_type",
    "error_message",
    "detail",
    "item",
    "reused_from_run_id",
)

_UNENDED_STEP_STATUSES: Final = (StepStatus.NOT_STARTED.value, StepStatus.RUNNING.value)

type UpsertInsert = PostgresqlInsert | SqliteInsert


class WorkflowRunTables(NamedTuple):
    runs: Table
    steps: Table
    heartbeats: Table
    reports: Table


class WorkflowRunStatements:
    """``serialize_time`` answers a time in the form the database's time columns take, and
    ``build_upsert`` is the database's own ``insert``, which carries ON CONFLICT."""

    def __init__(
        self,
        tables: WorkflowRunTables,
        serialize_time: Callable[[datetime], object],
        build_upsert: Callable[[Table], UpsertInsert],
    ) -> None:
        self._runs = tables.runs
        self._steps = tables.steps
        self._heartbeats = tables.heartbeats
        self._reports = tables.reports
        self._serialize_time = serialize_time
        self._build_upsert = build_upsert

    def build_run_insert(self, run: WorkflowRunRecord) -> Insert:
        return self._runs.insert().values(
            run_id=run.run_id,
            project=run.request.project,
            workflow_name=run.request.workflow_name,
            code_hash=run.request.code_hash,
            values_json=serialize_values(run.request.values),
            steps_json=serialize_steps(run.request.steps),
            solve_params_json=serialize_solve_params(run.request.solve_params),
            up_to_step_key=run.request.up_to_step_key,
            from_run_id=run.request.from_run_id,
            from_step_key=run.request.from_step_key,
            status=run.status.value,
            created_at=self._serialize_time(run.created_at),
            executor_id=run.executor_id,
        )

    def build_run_query(self, run_id: str) -> Select[Any]:
        return select(self._runs).where(self._runs.c.run_id == run_id)

    def build_steps_query(self, run_id: str) -> Select[Any]:
        steps = self._steps
        return select(steps).where(steps.c.run_id == run_id).order_by(steps.c.sequence)

    def build_run_list_query(
        self, filter: WorkflowRunFilter | None, offset: int, limit: int | None
    ) -> Select[Any]:
        runs = self._runs
        return (
            select(runs)
            .where(*self._build_columns_naming(filter))
            .order_by(runs.c.created_at.desc(), runs.c.run_id.desc())
            .offset(offset)
            .limit(limit)
        )

    def build_run_count_query(self, filter: WorkflowRunFilter | None) -> Select[Any]:
        runs = self._runs
        return select(func.count()).select_from(runs).where(*self._build_columns_naming(filter))

    def build_unowned_query(self, live_executor_ids: Collection[str]) -> Select[Any]:
        runs = self._runs
        owner = runs.c.executor_id
        return (
            select(runs)
            .where(
                runs.c.status.in_(_LIVE_STATUSES),
                or_(owner.is_(None), owner.not_in(list(live_executor_ids))),
            )
            .order_by(runs.c.created_at, runs.c.run_id)
        )

    def build_start(self, run_id: str) -> Update:
        # A repeated start must not move the time the run first started.
        started_at = func.coalesce(self._runs.c.started_at, self._build_now())
        return self._build_run_update(
            run_id, {"status": WorkflowRunStatus.RUNNING.value, "started_at": started_at}
        )

    def build_cancel_request(self, run_id: str) -> Update:
        return self._build_run_update(run_id, {"is_cancel_requested": True})

    def build_takeover(self, run_id: str, held_by: str | None, executor_id: str) -> Update:
        return self._build_held_update(run_id, held_by, {"executor_id": executor_id, "note": None})

    def build_note(self, run_id: str, held_by: str | None, note: str) -> Update:
        return self._build_held_update(run_id, held_by, {"note": note})

    def build_outcome(
        self, run_id: str, held_by: str | None, status: WorkflowRunStatus, note: str | None
    ) -> Update:
        ended = {"status": status.value, "finished_at": self._build_now(), "note": note}
        return self._build_held_update(run_id, held_by, ended)

    def build_step_upsert(self, run_id: str, steps: Sequence[StepRecord]) -> Insert:
        statement = self._build_upsert(self._steps).values(
            [self._build_step_row(run_id, step) for step in steps]
        )
        replaced = {field: statement.excluded[field] for field in _REPLACED_STEP_FIELDS}
        return statement.on_conflict_do_update(
            index_elements=[self._steps.c.run_id, self._steps.c.step_key],
            set_={**replaced, "started_at": self._build_start_of_a_replaced_step(statement)},
            where=self._steps.c.status.in_(_UNENDED_STEP_STATUSES),
        )

    def _build_start_of_a_replaced_step(self, statement: UpsertInsert) -> ColumnElement[Any]:
        """A row that has not started yet holds the time its list was written, so the row that
        replaces it brings the time the step began; a running row keeps its first start."""
        return case(
            (self._steps.c.status == StepStatus.NOT_STARTED.value, statement.excluded.started_at),
            else_=self._steps.c.started_at,
        )

    def build_report_upsert(
        self, run_id: str, step_key: str, report_json: str, *, held_by: str | None = None
    ) -> Insert:
        """A replay of the collect step writes the same report again. ``held_by`` tests the
        run's executor inside this one statement, so a write whose executor lost the run
        inserts no row.

        This alone orders nothing on PostgreSQL: at READ COMMITTED the test reads the
        statement's snapshot and takes no lock, so a takeover can commit after the test
        passes and the write still lands. The PostgreSQL adapter therefore locks the run's
        row with ``build_owned_run_lock`` first. SQLite has one writer, so its write
        transaction serialises against the takeover and this test is enough there.
        """
        reports = self._reports
        source = select(
            literal(run_id).label("run_id"),
            literal(step_key).label("step_key"),
            literal(report_json).label("report_json"),
            literal(self._build_now()).label("recorded_at"),
        )
        if held_by is not None:
            runs = self._runs
            source = source.where(
                select(runs.c.run_id)
                .where(runs.c.run_id == run_id, runs.c.executor_id == held_by)
                .exists()
            )
        statement = self._build_upsert(reports).from_select(
            ["run_id", "step_key", "report_json", "recorded_at"], source
        )
        return statement.on_conflict_do_update(
            index_elements=[reports.c.run_id, reports.c.step_key],
            set_={
                "report_json": statement.excluded.report_json,
                "recorded_at": statement.excluded.recorded_at,
            },
        )

    def build_owned_run_lock(self, run_id: str, held_by: str) -> Select[Any]:
        """Locks the run's row and answers it only while ``held_by`` holds it, so a takeover
        cannot commit between the test and the caller's write. PostgreSQL needs this: at
        READ COMMITTED an EXISTS inside the write reads a snapshot and takes no lock, so the
        write can pass the test and still land after a takeover. SQLite has one writer, so
        its write transaction serialises against the takeover on its own.
        """
        runs = self._runs
        return (
            select(runs.c.executor_id)
            .where(runs.c.run_id == run_id, runs.c.executor_id == held_by)
            .with_for_update()
        )

    def build_report_query(self, run_id: str, step_key: str) -> Select[Any]:
        reports = self._reports
        return select(reports).where(reports.c.run_id == run_id, reports.c.step_key == step_key)

    def build_reports_query(self, run_id: str) -> Select[Any]:
        reports = self._reports
        return select(reports).where(reports.c.run_id == run_id).order_by(reports.c.step_key)

    def build_beat_upsert(self, executor_id: str, beat_at: float) -> Insert:
        statement = self._build_upsert(self._heartbeats).values(
            executor_id=executor_id, beat_at=beat_at
        )
        return statement.on_conflict_do_update(
            index_elements=[self._heartbeats.c.executor_id],
            set_={"beat_at": statement.excluded.beat_at},
        )

    def build_live_executors_query(self, since: float) -> Select[Any]:
        heartbeats = self._heartbeats
        return (
            select(heartbeats.c.executor_id)
            .where(heartbeats.c.beat_at >= since)
            .order_by(heartbeats.c.executor_id)
        )

    def build_beats_delete(self, before: float) -> Delete:
        return delete(self._heartbeats).where(self._heartbeats.c.beat_at < before)

    def _build_columns_naming(self, filter: WorkflowRunFilter | None) -> list[ColumnElement[bool]]:
        if filter is None:
            return []
        columns: list[ColumnElement[bool]] = []
        # A project left None is skipped, not compared: `== None` renders as IS NULL.
        if filter.project is not None:
            columns.append(self._runs.c.project == filter.project)
        if filter.is_latest_of_each_workflow:
            columns.extend(self._build_latest_of_each_workflow())
        return columns

    def _build_latest_of_each_workflow(self) -> list[ColumnElement[bool]]:
        runs = self._runs
        newer = runs.alias("newer")
        # The tie on created_at falls to run_id, as the list's order does.
        is_newer = or_(
            newer.c.created_at > runs.c.created_at,
            and_(newer.c.created_at == runs.c.created_at, newer.c.run_id > runs.c.run_id),
        )
        newer_run_of_workflow = select(newer.c.run_id).where(
            newer.c.workflow_name == runs.c.workflow_name,
            newer.c.project.is_not_distinct_from(runs.c.project),
            is_newer,
        )
        return [runs.c.workflow_name.is_not(None), ~newer_run_of_workflow.exists()]

    def _build_held_update(
        self, run_id: str, held_by: str | None, values: dict[str, Any]
    ) -> Update:
        owner = self._runs.c.executor_id
        held = owner.is_(None) if held_by is None else owner == held_by
        return self._build_run_update(run_id, values, held)

    def _build_run_update(
        self, run_id: str, values: dict[str, Any], *guards: ColumnElement[bool]
    ) -> Update:
        runs = self._runs
        return (
            runs.update()
            .where(runs.c.run_id == run_id, runs.c.status.in_(_LIVE_STATUSES), *guards)
            .values(**values)
        )

    def _build_step_row(self, run_id: str, step: StepRecord) -> dict[str, object]:
        finished_at = step.finished_at
        return {
            "run_id": run_id,
            **step.model_dump(mode="json"),
            "started_at": self._serialize_time(step.started_at),
            "finished_at": None if finished_at is None else self._serialize_time(finished_at),
            "item": serialize_item(step.item),
        }

    def _build_now(self) -> object:
        return self._serialize_time(datetime.now(UTC))
