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
    case,
    delete,
    exists,
    false,
    func,
    literal,
    or_,
    select,
)
from sqlalchemy.dialects.postgresql import Insert as PostgresqlInsert
from sqlalchemy.dialects.sqlite import Insert as SqliteInsert
from tz_ps_models import (
    RunRetention,
    SavedStepOutput,
    StepRecord,
    StepStatus,
    WorkflowRunRecord,
    WorkflowRunRequest,
    WorkflowRunStatus,
)

from tz_ps_datawarehouse.adapters.outbound._workflow_run_records import (
    serialize_item,
    serialize_solve_params,
    serialize_steps,
    serialize_values,
)
from tz_ps_datawarehouse.workflow_run_store import (
    SavedProjectSpan,
    SavedStepOutputFilter,
    WorkflowRunFilter,
)

_LIVE_STATUSES: Final = (WorkflowRunStatus.QUEUED.value, WorkflowRunStatus.RUNNING.value)

LIVE_RUN_OF_A_STORED_WORKFLOW: Final = (
    "status IN ("
    + ", ".join(f"'{status}'" for status in _LIVE_STATUSES)
    + ") AND workflow_version_id IS NOT NULL"
)
"""The rows that the guard of one live run for each stored workflow covers, as the WHERE
clause of a partial unique index. Both databases write the same text, so the index and
``build_live_run_of_workflow_query`` cannot drift apart."""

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


def build_expiry_cutoff(now: datetime, retention: RunRetention) -> datetime:
    """The instant a run must have ended at or before to be past its age. To UTC before
    the subtraction: a zone with daylight saving takes a wall-clock day off a wall-clock
    time, which is 23 or 25 hours across a transition."""
    return now.astimezone(UTC) - retention.kept_for


class WorkflowRunTables(NamedTuple):
    runs: Table
    steps: Table
    heartbeats: Table
    reports: Table
    saves: Table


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
        self._saves = tables.saves
        self._serialize_time = serialize_time
        self._build_upsert = build_upsert

    def build_run_insert(self, run: WorkflowRunRecord, idempotency_key: str | None) -> Insert:
        return self._runs.insert().values(
            idempotency_key=idempotency_key,
            run_id=run.run_id,
            project=run.request.project,
            workflow_name=run.request.workflow_name,
            workflow_version_id=run.request.workflow_version_id,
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

    def build_claimed_run_query(self, idempotency_key: str) -> Select[Any]:
        return select(self._runs).where(self._runs.c.idempotency_key == idempotency_key)

    def build_live_run_of_workflow_query(self, request: WorkflowRunRequest) -> Select[Any]:
        """The live run that the guard of one live run for each stored workflow refuses a
        second run against. It answers no row for a request that names no workflow version."""
        runs = self._runs
        return (
            select(runs.c.run_id)
            .where(
                runs.c.project == request.project,
                runs.c.workflow_name == request.workflow_name,
                runs.c.workflow_version_id.is_not(None),
                runs.c.status.in_(_LIVE_STATUSES),
            )
            .order_by(runs.c.created_at, runs.c.run_id)
            .limit(1)
        )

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
        return (
            select(runs)
            .where(runs.c.status.in_(_LIVE_STATUSES), ~self._build_live_owner_test(since))
            .order_by(runs.c.created_at, runs.c.run_id)
        )

    def _build_live_owner_test(self, since: float) -> ColumnElement[bool]:
        """True where an executor with a beat at or after ``since`` holds the run. A run that
        names no executor matches no beat, so it is unowned too."""
        runs, beats = self._runs, self._heartbeats
        return exists().where(beats.c.executor_id == runs.c.executor_id, beats.c.beat_at >= since)

    def build_start(self, run_id: str) -> Update:
        # A repeated start must not move the time the run first started.
        started_at = func.coalesce(self._runs.c.started_at, self._build_now())
        return self._build_run_update(
            run_id, {"status": WorkflowRunStatus.RUNNING.value, "started_at": started_at}
        )

    def build_cancel_request(self, run_id: str) -> Update:
        return self._build_run_update(run_id, {"is_cancel_requested": True})

    def build_unheld_cancel(self, run_id: str, since: float) -> Update:
        """Ends a live run that no executor with a beat at or after ``since`` holds. It
        clears the note and starts the output cache, as the end of a held run does."""
        now = self._build_now()
        ended = {
            "status": WorkflowRunStatus.CANCELLED.value,
            "finished_at": now,
            "note": None,
            "outputs_used_at": self._build_later_use(now),
        }
        return self._build_run_update(run_id, ended, ~self._build_live_owner_test(since))

    def build_running_steps_cancel(self, run_id: str) -> Update:
        steps = self._steps
        return (
            steps.update()
            .where(steps.c.run_id == run_id, steps.c.status == StepStatus.RUNNING.value)
            .values(status=StepStatus.CANCELLED.value, finished_at=self._build_now())
        )

    def build_takeover(self, run_id: str, held_by: str | None, executor_id: str) -> Update:
        return self._build_held_update(run_id, held_by, {"executor_id": executor_id, "note": None})

    def build_note(self, run_id: str, held_by: str | None, note: str) -> Update:
        return self._build_held_update(run_id, held_by, {"note": note})

    def build_outcome(
        self, run_id: str, held_by: str | None, status: WorkflowRunStatus, note: str | None
    ) -> Update:
        # The end of a run is the first use of its outputs, so the cache counts from here.
        now = self._build_now()
        ended = {
            "status": status.value,
            "finished_at": now,
            "note": note,
            "outputs_used_at": self._build_later_use(now),
        }
        return self._build_held_update(run_id, held_by, ended)

    def build_outputs_use(self, run_id: str, used_at: datetime) -> Update:
        """A stale write still matches its row, because a caller reads no row as the outputs
        being gone."""
        runs = self._runs
        return (
            runs.update()
            .where(runs.c.run_id == run_id, runs.c.outputs_deleted_at.is_(None))
            .values(outputs_used_at=self._build_later_use(self._serialize_time(used_at)))
        )

    def _build_later_use(self, used_at: object) -> ColumnElement[Any]:
        """The last use of a run's outputs never moves back. Two writers can take their times
        in one order and write them in the other, and a sweep whose limit falls between the
        two would then delete outputs that the later one used."""
        use = self._runs.c.outputs_used_at
        return case((or_(use.is_(None), use < used_at), used_at), else_=use)

    def build_unused_outputs_query(self, unused_since: datetime) -> Select[Any]:
        """The end of a run counts as the last use when no use is written, because a process
        of the previous release ends a run without one, and the backfill reaches only the
        rows that already had an end."""
        runs = self._runs
        last_use = func.coalesce(runs.c.outputs_used_at, runs.c.finished_at)
        return (
            select(runs)
            .where(
                ~runs.c.status.in_(_LIVE_STATUSES),
                runs.c.outputs_deleted_at.is_(None),
                last_use.is_not(None),
                last_use < self._serialize_time(unused_since),
                ~self._build_reader_exists(runs.c.run_id),
            )
            .order_by(last_use, runs.c.run_id)
        )

    def build_outputs_deletion(self, run_id: str, used_at: datetime | None) -> Update:
        """Guarded on the last use the sweep read, so a read that moved it wins, and on the
        readers, because a run that starts from a step of this one moves no use of it."""
        runs = self._runs
        use = runs.c.outputs_used_at
        unmoved = use.is_(None) if used_at is None else use == self._serialize_time(used_at)
        return (
            runs.update()
            .where(
                runs.c.run_id == run_id,
                runs.c.outputs_deleted_at.is_(None),
                unmoved,
                ~self._build_reader_exists(literal(run_id)),
            )
            .values(outputs_deleted_at=self._build_now())
        )

    def _build_reader_exists(self, run_id: ColumnElement[Any]) -> ColumnElement[bool]:
        """Whether another run still reads the outputs of this one, by either of the two rows
        that name it. ``from_run_id`` is written when the run is created, so a run from a step
        holds this one from its start, through the time it waits in the queue.
        ``reused_from_run_id`` is written when a step reuses an output, and it names the run
        that recorded that output, which is not always the run the reader started from. Each
        reader holds what it names until its own outputs go, so a chain of reuses goes from
        its newest run down."""
        readers = self._runs.alias("readers")
        return or_(
            exists(
                select(literal(1)).where(
                    readers.c.from_run_id == run_id, readers.c.outputs_deleted_at.is_(None)
                )
            ),
            exists(
                select(literal(1))
                .select_from(self._steps.join(readers, readers.c.run_id == self._steps.c.run_id))
                .where(
                    self._steps.c.reused_from_run_id == run_id,
                    readers.c.outputs_deleted_at.is_(None),
                )
            ),
        )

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

    def build_save_upsert(self, saved: SavedStepOutput) -> Insert:
        """The row is selected from the run it names, so a save of a run the store does not
        hold writes nothing and the caller needs no read before the write. A replay of the
        save writes the same row, which the ``where`` leaves as it is. The warehouse can
        answer another version for one output and one name, after a save as a new network and
        then as a new version of it, after a delete and a second save, and on a NON_VERSIONED
        warehouse, so a row that names another version takes the new one."""
        row = self._build_save_row(saved)
        saves = self._saves
        source = select(
            *[literal(value, saves.c[name].type).label(name) for name, value in row.items()]
        ).where(self._runs.c.run_id == saved.workflow_run_id)
        statement = self._build_upsert(saves).from_select(list(row), source)
        return statement.on_conflict_do_update(
            index_elements=[
                self._saves.c.run_id,
                self._saves.c.step_key,
                self._saves.c.network_project,
                self._saves.c.network_name,
            ],
            set_={
                "version_id": statement.excluded.version_id,
                "saved_at": statement.excluded.saved_at,
            },
            where=self._saves.c.version_id != statement.excluded.version_id,
        )

    def build_saves_query(self, filter: SavedStepOutputFilter | None) -> Select[Any]:
        saves = self._saves
        return (
            select(saves)
            .where(*self._build_saves_naming(filter))
            .order_by(saves.c.saved_at, saves.c.run_id, saves.c.step_key, saves.c.network_name)
        )

    def _build_saves_naming(
        self, filter: SavedStepOutputFilter | None
    ) -> list[ColumnElement[bool]]:
        if filter is None:
            return []
        named = {
            self._saves.c.run_id: filter.workflow_run_id,
            self._saves.c.project: filter.project,
            self._saves.c.workflow_name: filter.workflow_name,
        }
        # A field left None is skipped, not compared: `== None` renders as IS NULL.
        columns = [column == value for column, value in named.items() if value is not None]
        if filter.spans is not None:
            inside = (self._build_columns_inside_span(span) for span in filter.spans)
            columns.append(or_(false(), *inside))
        return columns

    def _build_columns_inside_span(self, span: SavedProjectSpan) -> ColumnElement[bool]:
        saves = self._saves
        columns = [saves.c.project == span.project]
        if span.saved_from is not None:
            columns.append(saves.c.saved_at >= self._serialize_time(span.saved_from))
        if span.saved_before is not None:
            columns.append(saves.c.saved_at < self._serialize_time(span.saved_before))
        return and_(*columns)

    def _build_save_row(self, saved: SavedStepOutput) -> dict[str, object]:
        return {
            "run_id": saved.workflow_run_id,
            "step_key": saved.step_key,
            "project": saved.project,
            "workflow_name": saved.workflow_name,
            "network_project": saved.network.project,
            "network_name": saved.network.name,
            "version_id": saved.network.version_id,
            "saved_at": self._serialize_time(saved.saved_at),
        }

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

    def build_beat_delete(self, executor_id: str) -> Delete:
        return delete(self._heartbeats).where(self._heartbeats.c.executor_id == executor_id)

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
        if filter.workflow_name is not None:
            columns.append(self._runs.c.workflow_name == filter.workflow_name)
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
