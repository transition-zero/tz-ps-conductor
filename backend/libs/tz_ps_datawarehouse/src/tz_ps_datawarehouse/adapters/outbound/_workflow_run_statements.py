"""The workflow run store's statements and the heartbeat store's, over the tables of either
database."""

from __future__ import annotations

import json
from collections.abc import Callable, Mapping, Sequence
from datetime import UTC, datetime
from typing import Any, Final, NamedTuple

from sqlalchemy import (
    ColumnElement,
    Delete,
    FromClause,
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
    SavedStepOutput,
    StepRecord,
    StepStatus,
    WorkflowRunRecord,
    WorkflowRunRequest,
    WorkflowRunStatus,
)

from tz_ps_datawarehouse.adapters.outbound._workflow_run_records import (
    serialize_given_variable_names,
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
    + ") AND workflow_first_version_id IS NOT NULL"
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

type UpsertInsert = PostgresqlInsert | SqliteInsert


class WorkflowRunTables(NamedTuple):
    runs: Table
    steps: Table
    heartbeats: Table
    saves: Table


class WorkflowRunStatements:
    """``serialize_time`` answers a time in the form the database's time columns take, and
    ``build_upsert`` is the database's own ``insert``, which carries ON CONFLICT.
    ``build_version_names`` answers the rows of a JSON object of version ids to names, bound
    as one value, as a table of the given name with the columns ``version_id`` and ``name``:
    a project can hold more versions than a statement takes bound values. One statement
    holds two such tables, so each takes a name of its own."""

    def __init__(
        self,
        tables: WorkflowRunTables,
        serialize_time: Callable[[datetime], object],
        build_upsert: Callable[[Table], UpsertInsert],
        build_version_names: Callable[[str, str], FromClause],
    ) -> None:
        self._runs = tables.runs
        self._steps = tables.steps
        self._heartbeats = tables.heartbeats
        self._saves = tables.saves
        self._serialize_time = serialize_time
        self._build_upsert = build_upsert
        self._build_version_names = build_version_names

    def build_run_insert(self, run: WorkflowRunRecord, idempotency_key: str | None) -> Insert:
        return self._runs.insert().values(
            idempotency_key=idempotency_key,
            run_id=run.run_id,
            project=run.request.project,
            workflow_name=run.request.workflow_name,
            workflow_version_id=run.request.workflow_version_id,
            workflow_first_version_id=run.request.workflow_first_version_id,
            code_hash=run.request.code_hash,
            values_json=serialize_values(run.request.values),
            steps_json=serialize_steps(run.request.steps),
            solve_params_json=serialize_solve_params(run.request.solve_params),
            up_to_step_key=run.request.up_to_step_key,
            from_run_id=run.request.from_run_id,
            from_step_key=run.request.from_step_key,
            given_variable_names_json=serialize_given_variable_names(
                run.request.given_variable_names
            ),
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
        second run against. It answers no row for a request that names no first version."""
        runs = self._runs
        first_version_id = request.workflow_first_version_id
        # `== None` renders as IS NULL, which would match every live notebook run.
        held = (
            false()
            if first_version_id is None
            else runs.c.workflow_first_version_id == first_version_id
        )
        return (
            select(runs.c.run_id)
            .where(held, runs.c.status.in_(_LIVE_STATUSES))
            .order_by(runs.c.created_at, runs.c.run_id)
            .limit(1)
        )

    def build_steps_query(self, run_id: str) -> Select[Any]:
        steps = self._steps
        return select(steps).where(steps.c.run_id == run_id).order_by(steps.c.sequence)

    def build_run_list_query(
        self, filter: WorkflowRunFilter | None, offset: int, limit: int | None
    ) -> Select[Any]:
        listed = self._build_runs_named(filter).subquery("listed")
        return (
            select(listed)
            .order_by(listed.c.created_at.desc(), listed.c.run_id.desc())
            .offset(offset)
            .limit(limit)
        )

    def build_run_count_query(self, filter: WorkflowRunFilter | None) -> Select[Any]:
        listed = self._build_runs_named(filter).subquery("listed")
        return select(func.count()).select_from(listed)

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
        return statement.on_conflict_do_update(
            index_elements=[self._steps.c.run_id, self._steps.c.step_key],
            set_={field: statement.excluded[field] for field in _REPLACED_STEP_FIELDS},
            where=self._steps.c.status == StepStatus.RUNNING.value,
        )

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
        order = (saves.c.saved_at, saves.c.run_id, saves.c.step_key, saves.c.network_name)
        if filter is None:
            return select(saves).order_by(*order)
        names = filter.workflow_names_by_version if filter.workflow_name is not None else None
        source, workflow_name = self._build_named_source(saves, names)
        named = {
            saves.c.run_id: filter.workflow_run_id,
            saves.c.project: filter.project,
            workflow_name: filter.workflow_name,
        }
        # A field left None is skipped, not compared: `== None` renders as IS NULL.
        columns = [column == value for column, value in named.items() if value is not None]
        if filter.spans is not None:
            inside = (self._build_columns_inside_span(span) for span in filter.spans)
            columns.append(or_(false(), *inside))
        return select(saves).select_from(source).where(*columns).order_by(*order)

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
            "workflow_version_id": saved.workflow_version_id,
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

    def build_beats_delete(self, before: float) -> Delete:
        return delete(self._heartbeats).where(self._heartbeats.c.beat_at < before)

    def _build_runs_named(self, filter: WorkflowRunFilter | None) -> Select[Any]:
        """The runs ``filter`` keeps, with every column of a run and no order."""
        runs = self._runs
        if filter is None:
            return select(runs)
        names = (
            filter.workflow_names_by_version
            if filter.workflow_name is not None or filter.is_latest_of_each_workflow
            else None
        )
        source, workflow_name = self._build_named_source(runs, names)
        columns: list[ColumnElement[bool]] = []
        # A project left None is skipped, not compared: `== None` renders as IS NULL.
        if filter.project is not None:
            columns.append(runs.c.project == filter.project)
        if filter.workflow_name is not None:
            columns.append(workflow_name == filter.workflow_name)
        if filter.is_live:
            columns.append(runs.c.status.in_(_LIVE_STATUSES))
        if filter.is_without_first_version:
            columns.append(runs.c.workflow_first_version_id.is_(None))
        if filter.workflow_version_ids is not None:
            columns.append(self._build_version_membership(runs, filter.workflow_version_ids))
        if not filter.is_latest_of_each_workflow:
            return select(runs).select_from(source).where(*columns)
        # The tie on created_at falls to run_id, as the list's order does.
        rank = (
            func.row_number()
            .over(
                partition_by=(runs.c.project, workflow_name),
                order_by=(runs.c.created_at.desc(), runs.c.run_id.desc()),
            )
            .label("latest_rank")
        )
        ranked = (
            select(runs, rank)
            .select_from(source)
            .where(*columns, runs.c.workflow_name.is_not(None))
            .subquery("ranked")
        )
        return select(*(ranked.c[column.name] for column in runs.columns)).where(
            ranked.c.latest_rank == 1
        )

    def _build_named_source(
        self, table: Table, names: Mapping[str, str] | None
    ) -> tuple[FromClause, ColumnElement[str | None]]:
        """``table`` joined to ``names``, and the name a row reads under: its version's name
        in ``names``, else the one it recorded."""
        recorded: ColumnElement[str | None] = table.c.workflow_name
        if not names:
            return table, recorded
        version_names = self._build_version_names(json.dumps(dict(names)), "version_names")
        source = table.outerjoin(
            version_names, version_names.c.version_id == table.c.workflow_version_id
        )
        return source, func.coalesce(version_names.c.name, recorded)

    def _build_version_membership(
        self, table: Table, version_ids: frozenset[str]
    ) -> ColumnElement[bool]:
        """Bound as one JSON value, as the names are, so no count of versions reaches a bind
        limit."""
        if not version_ids:
            return false()
        members = self._build_version_names(
            json.dumps(dict.fromkeys(version_ids, "")), "version_members"
        )
        return table.c.workflow_version_id.in_(select(members.c.version_id))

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
