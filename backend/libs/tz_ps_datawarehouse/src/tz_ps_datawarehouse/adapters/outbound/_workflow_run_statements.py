"""The workflow run store's statements and the heartbeat store's, over the tables of either
database."""

from __future__ import annotations

from collections.abc import Callable, Sequence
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
    delete,
    exists,
    false,
    func,
    or_,
    select,
)
from sqlalchemy.dialects.postgresql import Insert as PostgresqlInsert
from sqlalchemy.dialects.sqlite import Insert as SqliteInsert
from tz_ps_models import (
    RunRetention,
    StepRecord,
    StepStatus,
    WorkflowRunRecord,
    WorkflowRunStatus,
)

from tz_ps_datawarehouse.adapters.outbound._workflow_run_records import (
    serialize_solve_params,
    serialize_steps,
    serialize_values,
)
from tz_ps_datawarehouse.workflow_run_store import WorkflowRunFilter

_LIVE_STATUSES: Final = (WorkflowRunStatus.QUEUED.value, WorkflowRunStatus.RUNNING.value)

# Each field of a step but started_at, which keeps the time the step first started.
_REPLACED_STEP_FIELDS: Final = ("status", "finished_at", "error_type", "error_message", "detail")

type UpsertInsert = PostgresqlInsert | SqliteInsert


def build_expiry_cutoff(now: datetime, retention: RunRetention) -> datetime:
    """The instant a run must have ended at or before to be past its age. To UTC before
    the subtraction: a zone with daylight saving takes a wall-clock day off a wall-clock
    time, which is 23 or 25 hours across a transition."""
    return now.astimezone(UTC) - retention.kept_for


class WorkflowRunTables(NamedTuple):
    runs: Table
    steps: Table
    heartbeats: Table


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

    def build_unowned_query(self, since: float) -> Select[Any]:
        runs = self._runs
        beats = self._heartbeats
        # A run that names no executor matches no beat, so it is unowned too.
        has_a_live_owner = exists().where(
            beats.c.executor_id == runs.c.executor_id, beats.c.beat_at >= since
        )
        return (
            select(runs)
            .where(runs.c.status.in_(_LIVE_STATUSES), ~has_a_live_owner)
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
        return statement.on_conflict_do_update(
            index_elements=[self._steps.c.run_id, self._steps.c.step_key],
            set_={field: statement.excluded[field] for field in _REPLACED_STEP_FIELDS},
            where=self._steps.c.status == StepStatus.RUNNING.value,
        )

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

    def build_expired_runs_query(self, retention: RunRetention, now: datetime) -> Select[Any]:
        """Only an ended run is ever answered: every test below compares ``finished_at``,
        which a queued or running run has not got, and SQL answers no row for NULL."""
        runs = self._runs
        cutoff = build_expiry_cutoff(now, retention)
        past_its_age = runs.c.finished_at <= self._serialize_time(cutoff)
        expired: list[ColumnElement[bool]] = [past_its_age]
        if not retention.keeps_earlier_runs:
            expired.append(self._build_a_later_run_of_the_workflow_ended())
        return (
            select(runs.c.run_id)
            .where(or_(false(), *expired))
            .order_by(runs.c.created_at, runs.c.run_id)
        )

    def _build_a_later_run_of_the_workflow_ended(self) -> ColumnElement[bool]:
        runs = self._runs
        later = runs.alias("later")
        # The tie on finished_at falls to run_id, as the list's order does.
        is_later = or_(
            later.c.finished_at > runs.c.finished_at,
            and_(later.c.finished_at == runs.c.finished_at, later.c.run_id > runs.c.run_id),
        )
        later_run_of_workflow = select(later.c.run_id).where(
            # Two runs that name no workflow are not one workflow: NULL matches no name.
            later.c.workflow_name == runs.c.workflow_name,
            later.c.project.is_not_distinct_from(runs.c.project),
            is_later,
        )
        return later_run_of_workflow.exists()

    def build_run_delete(self, run_id: str) -> Delete:
        return delete(self._runs).where(self._runs.c.run_id == run_id)

    def build_steps_delete(self, run_id: str) -> Delete:
        return delete(self._steps).where(self._steps.c.run_id == run_id)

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
        }

    def _build_now(self) -> object:
        return self._serialize_time(datetime.now(UTC))
